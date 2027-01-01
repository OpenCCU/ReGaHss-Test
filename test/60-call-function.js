/* global describe, step, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, unicorn/no-await-expression-member */

// Tests Call() of a function of a file of the web server from a script of
// the remote script interfaces (/rega.exe, /tclrega.exe).
//
// The first call of a function parses it. ReGaHss parsed it into the code
// buffer of the script engine, which held the code of the calling script:
// the script ended with that call, and depending on its code and the code of
// the function ReGaHss crashed. Pages were not affected, as they are run from
// the code cache.
//
// - the statements after the first call of a function are executed
// - the same for calls in a loop, of several functions and of a function
//   that calls another function for the first time
// - the function and the script share their variables, as before

const fs = require('fs');
const path = require('path');

const {
    regaLabel,
    workerDir,
    ReGaInstance,
    requireRegaVersion
} = require('../lib/helper.js');

require('should');

const fixtureDir = path.join(__dirname, 'fixtures', 'www', 'call-function');

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;

    // script of the remote script interface (/rega.exe)
    const remote = async script => (await instance.exec(script)).output;

    // script of the interface of the Tcl binding (/tclrega.exe): the output is in front of the XML of the variables
    const tclrega = async script => {
        const response = await instance.client.request({
            method: 'POST', path: '/tclrega.exe', body: script + '\n', timeout: 30_000
        });
        response.statusCode.should.equal(200);
        return response.text.split('<xml>')[0];
    };

    // fixed in ReGaHss R1.00.0388.0293
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0293');
    });

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            const dir = path.join(workerDir(), 'call-function');
            fs.rmSync(dir, {recursive: true, force: true});
            fs.mkdirSync(dir, {recursive: true});
            fs.cpSync(fixtureDir, path.join(dir, 'www'), {recursive: true});
            instance = new ReGaInstance({name: 'call-function', httpDocPath: path.join(dir, 'www')});
            await instance.start({testFile: __filename});
            await instance.ready();
            await instance.waitFor(/ReGa entering normal operation/);
        });
    });

    describe('first call of a function', function () {
        step('should execute the statements after the call', async function () {
            this.timeout(30_000);
            const script = 'integer x = 41; Call("/fn/calls.fn::AddFirst()"); Write("after " # x);';
            (await remote(script)).should.equal('after 42');
            // the function is in the code cache now
            (await remote(script)).should.equal('after 42');
        });

        step('should go on with a loop that calls the function', async function () {
            this.timeout(30_000);
            (await remote('integer x = 0; integer n = 0; while (n < 3) { n = n + 1; Call("/fn/calls.fn::AddLoop()"); } Write(x # " " # n);')).should.equal('3 3');
        });

        step('should call two functions for the first time in one script', async function () {
            this.timeout(30_000);
            (await remote('integer x = 0; x = 40; Call("/fn/calls.fn::AddTwoA()"); Call("/fn/calls.fn::AddTwoB()"); Write("after " # x);')).should.equal('after 42');
        });

        step('should return from a function that calls another function for the first time', async function () {
            this.timeout(30_000);
            (await remote('integer x = 0; x = 41; Call("/fn/calls.fn::Outer()"); Write("after " # x);')).should.equal('outer 42 after 42');
        });

        step('should return from a function that is longer than the script', async function () {
            this.timeout(30_000);
            // (with the statements of the script in different lines, as a script of the Tcl binding has them)
            (await tclrega('integer x = 0;\nx = 41;\n\nCall("/fn/calls.fn::LongOuter()");\nWrite("after " # x);')).should.equal('long 161 after 161');
        });

        step('should execute the statements after the call of a script of the Tcl binding', async function () {
            this.timeout(30_000);
            (await tclrega('integer x = 0;\nx = 41;\nCall("/fn/calls.fn::AddTcl()");\nWrite("after " # x);')).should.equal('after 42');
        });

        step('should leave a script without its call as it is', async function () {
            this.timeout(30_000);
            // a function that does not exist is not called, the script goes on
            (await remote('integer x = 41; Call("/fn/calls.fn::Missing()"); Write("after " # x);')).should.equal('after 41');
            (await remote('integer x = 41; Call("/fn/missing.fn::AddFirst()"); Write("after " # x);')).should.equal('after 41');
        });
    });

    describe('cleanup', function () {
        step('should still run', async function () {
            this.timeout(30_000);
            (await remote('Write("alive");')).should.equal('alive');
        });

        step('should stop ReGaHss', async function () {
            this.timeout(60_000);
            await instance.stop();
            instance = null;
        });
    });

    after(async function () {
        if (instance) {
            await instance.stop();
        }
    });
});

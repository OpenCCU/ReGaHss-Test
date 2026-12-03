/* global describe, it, step, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, max-nested-callbacks, unicorn/no-await-expression-member */

// Worker threads of the programs (ProgramWorkerThreads in rega.conf): the
// activities of all programs are executed by one thread by default, so that
// an activity which takes long (a script waiting for system.Exec(), a device
// whose interface process answers late) delays the activities of all other
// programs. With ProgramWorkerThreads > 1 they are executed by several
// threads: the activities of a program are still executed one after another
// in their order and only one script of a program is executed at a time (the
// scripts share one script engine and, with ScriptVariableScope=global, their
// variables), but an activity taking long only delays the following ones of
// its program and the scripts of the other programs.
//
// An interface process which accepts a request but does not answer it does
// not block the executing thread forever any more (XmlRpcClientTimeout in
// rega.conf, in seconds).

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    fixtureDevice,
    waitForRega,
    requireRegaVersion,
    ReGaInstance
} = require('../lib/helper.js');
const {programScript} = require('../lib/program-builder.js');
const {
    sleep, exec, createSysvars, createProgram, set, value, until
} = require('../lib/script-helpers.js');

require('should');

// HmIP switch actuator of the fixtures (the HmIP-RF interface is simulated via
// XML-RPC, whose answers can be delayed)
const actuator = '000213C990986A';
const actuatorState = 'HmIP-RF.' + actuator + ':3.STATE';

// timeout of the requests to the interface processes (seconds)
const rpcTimeout = 4;

// destination script appending text to the string variable "PW Log"
const log = text => `object l = dom.GetObject("PW Log"); l.State(l.Value() # "${text}");`;
// destination script waiting for a command running for the given seconds
const block = seconds => `string so; string se; system.Exec("sleep ${seconds}", &so, &se);`;

const onTrue = sysvar => [[{sysvar, value: true, trigger: 'update'}]];

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: true, config: {ProgramWorkerThreads: 4, ScriptVariableScope: 'global', XmlRpcClientTimeout: rpcTimeout}});

    describe('worker threads of the programs (ProgramWorkerThreads=4)', function () {
        // added in ReGaHss R1.00.0388.0278
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0278');
        });

        describe('script waiting for system.Exec()', function () {
            let started;

            it('should create the programs', async function () {
                this.timeout(30_000);
                await createSysvars({
                    'PW Go': 'bool', 'PW A Done': 'bool', 'PW B Done': 'bool', 'PW Log': 'string'
                });
                // the script of "PW A" blocks for 3 seconds, its second activity follows it
                await createProgram({
                    name: 'PW A',
                    rules: [{conditions: onTrue('PW Go'), destinations: [{script: log('a') + block(3) + log('A')}, {sysvar: 'PW A Done', value: true}]}]
                });
                await createProgram({
                    name: 'PW B',
                    rules: [{conditions: onTrue('PW Go'), destinations: [{sysvar: 'PW B Done', value: true}]}]
                });
                await createProgram({
                    name: 'PW C',
                    rules: [{conditions: onTrue('PW Go'), destinations: [{script: log('c') + log('C')}]}]
                });
            });

            it('should execute the activity of another program while the script is waiting', async function () {
                this.timeout(30_000);
                started = Date.now();
                await set('PW Go', true);
                await until(() => value('PW B Done'), 'true', 2000);
                (Date.now() - started).should.be.below(2500);
            });

            it('should execute the following activity of the program after its script', async function () {
                this.timeout(30_000);
                (await value('PW A Done')).should.equal('false');
                await until(() => value('PW A Done'), 'true', 15_000);
                (Date.now() - started).should.be.aboveOrEqual(3000);
            });

            it('should execute the scripts of the programs one after another', async function () {
                this.timeout(30_000);
                await until(async () => (await value('PW Log')).length, 4, 15_000);
                (await value('PW Log')).should.match(/^(aAcC|cCaA)$/);
            });

            it('should log a warning about the script taking long', async function () {
                this.timeout(30_000);
                const line = await waitForRega(/the script of program 'PW A' \(ID \d+\) took \d+ ms/, {timeout: 10_000});
                line.should.containEql('delayed its following activities and the scripts of all programs');
            });
        });

        describe('device whose interface process answers late', function () {
            let started;

            it('should create the device and the programs', async function () {
                this.timeout(60_000);
                await simulator().interface('HmIP-RF').addDevices(fixtureDevice('HmIP-RF', actuator));
                await until(() => exec(`object dp = dom.GetObject("${actuatorState}"); if (dp) { Write("ok"); }`), 'ok', 30_000);

                await createSysvars({'PW Go2': 'bool', 'PW D Done': 'bool', 'PW E Done': 'bool'});
                await createProgram({
                    name: 'PW D',
                    rules: [{conditions: onTrue('PW Go2'), destinations: [{datapoint: actuatorState, value: true}, {sysvar: 'PW D Done', value: true}]}]
                });
                await createProgram({
                    name: 'PW E',
                    rules: [{conditions: onTrue('PW Go2'), destinations: [{sysvar: 'PW E Done', value: true}]}]
                });
            });

            it('should execute the activity of another program while the device is set', async function () {
                this.timeout(30_000);
                simulator().interface('HmIP-RF').setValueDelay = 2000;
                const called = simulator().waitForCall('setValue', {interface: 'HmIP-RF', match: ([address, key]) => address === actuator + ':3' && key === 'STATE', timeout: 10_000});
                started = Date.now();
                await set('PW Go2', true);
                await called;
                await until(() => value('PW E Done'), 'true', 1500);
                (Date.now() - started).should.be.below(2000);
                (await value('PW D Done')).should.equal('false');
            });

            it('should execute the following activity of the program after the device was set', async function () {
                this.timeout(30_000);
                await until(() => value('PW D Done'), 'true', 15_000);
                (Date.now() - started).should.be.aboveOrEqual(2000);
                // (the event of the simulated actuator)
                await until(() => value(actuatorState), 'true', 10_000);
            });

            it('should not wait longer than XmlRpcClientTimeout for an interface process not answering', async function () {
                this.timeout(60_000);
                simulator().interface('HmIP-RF').setValueDelay = (rpcTimeout + 20) * 1000;
                await set('PW D Done', false);
                await set('PW E Done', false);
                await sleep(300);
                const called = simulator().waitForCall('setValue', {interface: 'HmIP-RF', match: ([address, key]) => address === actuator + ':3' && key === 'STATE', timeout: 10_000});
                started = Date.now();
                await set('PW Go2', true);
                await called;
                const requested = Date.now();
                await until(() => value('PW D Done'), 'true', (rpcTimeout + 10) * 1000);
                const done = Date.now();
                (done - started).should.be.aboveOrEqual(rpcTimeout * 1000);
                // (given up about XmlRpcClientTimeout after the request was received,
                // with some tolerance for the following activity and the polling of
                // its result, long before the simulated interface would have answered)
                (done - requested).should.be.below((rpcTimeout + 4) * 1000);
                await waitForRega(new RegExp('XMLRPC \'setValue\': no answer within ' + (rpcTimeout * 1000) + ' ms'), {timeout: 10_000});
                simulator().interface('HmIP-RF').setValueDelay = 0;
            });
        });
    });

    cleanupTest();

    // (the worker threads get the same time to finish their activities as the
    // one thread executing them by default, then they are cancelled)
    describe('shutdown while programs are executing scripts waiting for system.Exec()', function () {
        // added in ReGaHss R1.00.0388.0278
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0278');
        });

        for (const threads of [4, 1]) {
            step('should terminate on SIGTERM within 30s (ProgramWorkerThreads=' + threads + ')', async function () {
                this.slow(30_000);
                this.timeout(120_000);
                const instance = new ReGaInstance({name: 'shutdown-workers-' + threads, config: {ProgramWorkerThreads: threads}});
                await instance.start({testFile: __filename});
                await instance.ready();
                await instance.waitFor(/ReGa entering normal operation/);
                await instance.exec(`
object sv = dom.CreateObject(OT_VARDP, "PW Stop");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(sv.ID());
sv.ValueType(ivtBinary);
sv.ValueSubType(istBool);
sv.State(false);
object mark = dom.CreateObject(OT_VARDP, "PW Stop Started");
dom.GetObject(ID_SYSTEM_VARIABLES).Add(mark.ID());
mark.ValueType(ivtBinary);
mark.ValueSubType(istBool);
mark.State(false);
dom.RTUpdate(0);`);
                for (const name of ['PW Stop A', 'PW Stop B', 'PW Stop C']) {
                    const program = await instance.exec(programScript({
                        name,
                        rules: [{conditions: onTrue('PW Stop'), destinations: [{script: 'dom.GetObject("PW Stop Started").State(true);' + block(8)}, {sysvar: 'PW Stop', value: false, delay: 1}]}]
                    }));
                    Number(program.output).should.be.above(0);
                }

                await instance.exec('dom.GetObject("PW Stop").State(true);');
                // (a script sets the marker right before it waits for system.Exec())
                const deadline = Date.now() + 15_000;
                while ((await instance.exec('Write(dom.GetObject("PW Stop Started").Value());')).output !== 'true') {
                    Date.now().should.be.below(deadline, 'no script of a program started, last log lines:\n' + instance.tail(20));
                    await sleep(100);
                }

                await sleep(1000);
                const result = await instance.stop({signal: 'SIGTERM', timeout: 30_000});
                result.killed.should.be.false('ReGaHss did not terminate within 30s, last log lines:\n' + instance.tail(20));
                ReGaInstance.isCrash(result).should.be.false('ReGaHss crashed on SIGTERM (' + (result.signal || 'exit code ' + result.code) + '), last log lines:\n' + instance.tail(20));
                (result.signal === null).should.be.true('ReGaHss was terminated by signal ' + result.signal);
            });
        }
    });
});

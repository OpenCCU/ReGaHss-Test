/* global describe, it, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// Signal mask of the commands of system.Exec(): ReGaHss runs a command in a
// child process created with fork() and execl(), which keeps the signal mask
// of the child process. Up to R1.00.0388.0284 the intermediate process of the
// double fork of a command executed in the background ("... &") blocked all
// signals instead of only SIGCHLD, so that the command and its child processes
// ran with all signals blocked: e.g. SIGTERM did not stop them. The commands
// write their signal mask (SigBlk of /proc/self/status), and a command in the
// background has to end on SIGTERM.

const fs = require('fs');
const path = require('path');

const {
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion,
    regaInstance
} = require('../lib/helper.js');
const {sleep, exec} = require('../lib/script-helpers.js');

require('should');

// signal mask with no signal blocked
const noneBlocked = 'SigBlk:\t0000000000000000';

/**
 * @param {string} file
 * @param {number} [timeout=10000]
 * @returns {Promise<string>} content of the file as soon as it has a complete line
 */
async function readWhenWritten(file, timeout = 10_000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const content = fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '';
        if (content.endsWith('\n') || Date.now() > deadline) {
            return content;
        }

        await sleep(100);
    }
}

/**
 * @param {string} cmdline - command line (arguments separated by NUL)
 * @returns {number[]} PIDs of the processes with this command line
 */
function findProcesses(cmdline) {
    return fs.readdirSync('/proc').filter(entry => /^\d+$/.test(entry)).filter(entry => {
        try {
            return fs.readFileSync(path.join('/proc', entry, 'cmdline'), 'latin1') === cmdline;
        } catch {
            return false;
        }
    }).map(Number);
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: false});

    describe('signal mask of the commands of system.Exec()', function () {
        // fixed in ReGaHss R1.00.0388.0285
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0285');
        });

        const file = name => path.join(regaInstance().workDir, name);

        it('should execute a command in the foreground with no signal blocked', async function () {
            this.timeout(30_000);
            const output = await exec('string so; string se; system.Exec("grep ^SigBlk: /proc/self/status", &so, &se); Write(so);');
            output.trim().should.equal(noneBlocked);
        });

        it('should execute a command in the background with no signal blocked', async function () {
            this.timeout(30_000);
            const result = file('sigblk-background.txt');
            fs.rmSync(result, {force: true});
            await exec(`system.Exec("grep ^SigBlk: /proc/self/status >${result} &");`);
            const output = await readWhenWritten(result);
            output.trim().should.equal(noneBlocked);
        });

        describe('command in the background stopped with SIGTERM', function () {
            // (an unusual duration to find the process by its command line)
            const cmdline = 'sleep\u0000317\u0000';
            let pids = [];

            after(function () {
                for (const pid of findProcesses(cmdline)) {
                    process.kill(pid, 'SIGKILL');
                }
            });

            it('should start the command', async function () {
                this.timeout(30_000);
                await exec('system.Exec("sleep 317 &");');
                const deadline = Date.now() + 10_000;
                while (pids.length === 0 && Date.now() < deadline) {
                    await sleep(100);
                    pids = findProcesses(cmdline);
                }

                pids.should.have.length(1);
            });

            it('should end on SIGTERM', async function () {
                this.timeout(30_000);
                process.kill(pids[0], 'SIGTERM');
                const deadline = Date.now() + 5000;
                while (findProcesses(cmdline).length > 0 && Date.now() < deadline) {
                    await sleep(100);
                }

                findProcesses(cmdline).should.be.empty();
            });
        });
    });

    cleanupTest();
});

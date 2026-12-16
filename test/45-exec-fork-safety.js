/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Commands of system.Exec() executed by the scripts of several programs at
// the same time: ReGaHss runs each command in a child process created with
// fork() (background commands "... &" with a double fork). Only the thread
// calling fork() exists in the child process, a lock another thread held at
// the time of the fork() (e.g. of the memory allocator) stays locked there
// forever. Until the command is executed, the child process may therefore
// only call async-signal-safe functions. Before, it allocated memory
// (opendir() marking the file descriptors close-on-exec, freopen()) and
// sporadically blocked with the ASan build until the execution limit (10
// seconds) killed it (seen in 39-program-scripts-parallel.js; glibc prepares
// its own allocator for fork(), so the blocking was not seen there).
// The test preloads src/forkcheck.c into ReGaHss, which reports each call of
// the memory allocator in its child processes before they executed their
// command: this detects the calls independent of whether a child process
// blocks in this test run.
// Under qemu user mode (aarch64, armhf) the test relies on ReGaInstance
// running the emulator with QEMU_LD_PREFIX=/: with a path prefix a child
// process sporadically blocked in qemu itself at its first open() (on the
// mutex of the path translation of qemu, held by another thread at the time
// of the fork()), which the many child processes of this test hit often.
// It also needs qemu >= 8.0 (see Dockerfile): with qemu 7.2 a child process
// sporadically blocked when translating its first code (on the mutex of the
// GLib slice allocator of the GTree of the translated code, held by another
// thread of qemu at the time of the fork()).

const {
    regaLabel,
    regaPreload,
    initTest,
    cleanupTest,
    requireRegaVersion,
    regaInstance
} = require('../lib/helper.js');
const {
    createSysvars, createProgram, set, value, until
} = require('../lib/script-helpers.js');

require('should');

// programs executing their commands at the same time and number of their executions
const programs = 6;
const rounds = 10;

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // (scripts of different programs are executed at the same time with
    // local variables, see 39-program-scripts-parallel.js)
    initTest({
        sim: false, normalOperation: true, forkcheck: true, config: {ProgramWorkerThreads: 4, ScriptVariableScope: 'local'}
    });

    describe('commands of system.Exec() executed by several scripts at the same time', function () {
        // fixed in ReGaHss R1.00.0388.0285
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0285');
        });

        it('should create the programs', async function () {
            this.timeout(30_000);
            const variables = {'FC Go': 'bool'};
            for (let index = 0; index < programs; index++) {
                variables['FC Count ' + index] = 'number';
                variables['FC Out ' + index] = 'string';
            }

            await createSysvars(variables);
            // each script executes a command with its output, a command
            // reading its input and a command in the background
            for (let index = 0; index < programs; index++) {
                await createProgram({
                    name: 'FC Exec ' + index,
                    rules: [{
                        conditions: [[{sysvar: 'FC Go', value: true, trigger: 'update'}]],
                        // (each trigger counts, see 37-condition-any-value.js)
                        breakOnRestart: false,
                        destinations: [{
                            script: `
string so; string se; string si = "in${index}";
string out = "";
system.Exec("echo out${index}", &so, &se);
out = out # so.Trim();
system.Exec("cat", &so, &se, si);
out = out # "," # so.Trim();
system.Exec("true &");
dom.GetObject("FC Out ${index}").State(out);
object c = dom.GetObject("FC Count ${index}");
c.State(c.Value() + 1);
`
                        }]
                    }]
                });
            }
        });

        it('should execute the commands of all scripts without waiting for the execution limit', async function () {
            this.timeout(rounds * 15_000);
            let slowest = 0;
            for (let round = 1; round <= rounds; round++) {
                const started = Date.now();
                await set('FC Go', true);
                for (let index = 0; index < programs; index++) {
                    // (a blocked child process is killed after 10 seconds)
                    await until(async () => Number(await value('FC Count ' + index)), round, 12_000);
                }

                slowest = Math.max(slowest, Date.now() - started);
            }

            slowest.should.be.below(8000);
            for (let index = 0; index < programs; index++) {
                (await value('FC Out ' + index)).should.equal('out' + index + ',in' + index);
            }
        });

        it('should not use the memory allocator in the child processes before executing their command', function () {
            // (the allocator of a preloaded sanitizer runtime replaces the
            // one of glibc checked by src/forkcheck.c)
            if (regaPreload) {
                this.skip();
            }

            const report = regaInstance().forkcheckReport();
            report.armed.should.be.true();
            // (foreground command: one fork, background command: two)
            report.forks.should.be.aboveOrEqual(programs * rounds * 4);
            // (lines "<function> <pid>", see src/forkcheck.c)
            const calls = report.calls.slice(0, 5).join(', ') + (report.calls.length > 5 ? ', ...' : '');
            report.calls.length.should.equal(0, report.calls.length + ' calls of the memory allocator in child processes before their command (' + calls + ')');
        });
    });

    cleanupTest();
});

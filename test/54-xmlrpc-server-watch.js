/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, max-nested-callbacks */

// Warnings about a slow XML-RPC server of ReGaHss: the server executes the
// calls of the interface processes (event, newDevices, listDevices, ...) one
// at a time, so that the events of all interfaces wait while one call takes
// long, and rfd and hs485d give up sending their events to ReGaHss after
// 2 x 10 s (and drop it as a receiver after 10 such calls). ReGaHss now logs
// - a call of an interface process which took 5 s or longer, with its method
//   and interface,
// - when its XML-RPC server answered a check of its own (every 5 s) only after
//   5 s or longer, with the call it was executing,
// - when ReGaHss did not run for a while (e.g. stopped or the system suspended).
// see https://github.com/orgs/OpenCCU/discussions/4932

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    regaInstance,
    waitForRega,
    fixtureDevice,
    requireRegaVersion
} = require('../lib/helper.js');
const {sleep} = require('../lib/script-helpers.js');

require('should');

const hmip = () => simulator().interface('HmIP-RF');
const contact = '0000D3C98C9233';

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('XML-RPC server watch', function () {
        initTest({sim: true});

        describe('slow calls and stops', function () {
            // added in ReGaHss R1.00.0388.0288
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0288');
            });

            it('should not warn while the calls are fast', async function () {
                this.timeout(30_000);
                const warnings = [];
                const untap = regaInstance().log.tap(line => {
                    if (/took \d+ ms: the events|answered only after|did not run for/.test(line)) {
                        warnings.push(line);
                    }
                });
                try {
                    await sleep(12_000);
                } finally {
                    untap();
                }

                warnings.should.deepEqual([]);
            });

            it('should warn about a call of an interface taking 5 s or longer and the late answer of its XML-RPC server', async function () {
                this.timeout(90_000);
                // (ReGaHss asks the interface for the parameter descriptions while it executes
                // newDevices, i.e. its XML-RPC server waits for the late answers; the BIN-RPC
                // client of the simulator gives up waiting for the answer to newDevices after
                // 5 s, like an interface process, while ReGaHss goes on)
                hmip().delays.getParamsetDescription = 2000;
                try {
                    const added = hmip().addDevices(fixtureDevice('HmIP-RF', contact)).catch(error => error);
                    await waitForRega(/XML-RPC method 'newDevices' of interface=HmIP-RF took \d+ ms: the events of all interfaces waited meanwhile/, {timeout: 80_000});
                    // (the check of the server every 5 s waited behind newDevices)
                    await waitForRega(/XML-RPC server answered only after \d+ ms, executing 'newDevices' of interface=HmIP-RF for \d+ ms at the request: the events of the interface processes waited as long/, {timeout: 10_000});
                    await added;
                } finally {
                    hmip().delays = {};
                }
            });

            it('should warn that ReGaHss did not run for a while', async function () {
                this.timeout(60_000);
                // (the test before ends with the log line of a check of the server, but ReGaHss
                // only notes the time the check ended after it: stopped in between, it would not
                // notice the stop, thus let it wait for its next check in 5 s first)
                await sleep(1500);
                process.kill(regaInstance().pid, 'SIGSTOP');
                try {
                    await sleep(20_000);
                } finally {
                    process.kill(regaInstance().pid, 'SIGCONT');
                }

                await waitForRega(/ReGaHss did not run for at least \d+ s \(process stopped or system suspended\)/, {timeout: 15_000});
            });
        });

        cleanupTest();
    });
});

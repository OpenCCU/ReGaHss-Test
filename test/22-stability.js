/* global describe, it */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, max-nested-callbacks */

// Long running stability/memory test (soak test): executes scripts, sends
// device events and lets programs and timers run for REGA_SOAK_SECONDS (a
// short run by default, longer in the nightly CI run) and tracks the
// resident memory (RSS), the number of threads and open file descriptors of
// ReGaHss. ReGaHss must stay alive and responsive and must not leak memory,
// threads or file descriptors (checked against a threshold after a warmup).

const {
    regaLabel,
    regaEmulator,
    regaPreload,
    regaVersion,
    compareRegaVersions,
    indent,
    initTest,
    cleanupTest,
    regaInstance,
    simulator
} = require('../lib/helper.js');
const {
    exec, createSysvars, createProgram, set, value, increment
} = require('../lib/script-helpers.js');

require('should');

const soakSeconds = Number(process.env.REGA_SOAK_SECONDS || 30);
// (emulated ReGaHss is slower, fewer iterations per second)
const slowdown = regaEmulator ? 4 : 1;

// a long HTML string in a script variable, which ReGaHss returns XML escaped
// in the response of /rega.exe (like clients polling HTML texts of system
// variables); up to R1.00.0388.0286 its memory was lost with each request
// (https://github.com/OpenCCU/OpenCCU/issues/4899, see also
// test/48-script-variable-memory.js)
const htmlVersion = regaVersion();
const htmlLoad = Boolean(htmlVersion) && compareRegaVersions(htmlVersion, 'R1.00.0388.0287') >= 0;
const html = '<span style="color: red">12.02.2027 13:00-14:00 Termin &amp; Info</span><br>'.repeat(256);

// one round of load: scripts, a system variable change triggering a program
// and a device event triggering a program (Key1 of the test regadom)
async function load(iteration) {
    await exec(`
string s = "iteration ${iteration}";
integer n = ${iteration};
object sv = dom.GetObject("Soak Number");
sv.State(sv.Value() + 1);
string ids = dom.GetObject(ID_DEVICES).EnumUsedIDs();
WriteLine(s # " " # n # " " # system.Date("%F %T"));`);
    if (htmlLoad) {
        await exec(`string html = "${html.replaceAll('"', String.raw`\"`)}";`);
    }

    await set('Soak Trigger', iteration % 2 === 0);
    await simulator().interface('BidCos-RF').event('BidCoS-RF:1', 'PRESS_SHORT', true);
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('stability (' + soakSeconds + 's soak)', function () {
        initTest({sim: true});

        const samples = [];

        // (a nested describe, so the tests run after the init steps of initTest())
        describe('soak', function () {
            it('should stay alive and responsive under load', async function () {
                this.timeout((soakSeconds + 90) * 1000 * slowdown);
                await createSysvars({'Soak Number': 'number', 'Soak Trigger': 'bool', 'Soak Count': 'number'});
                await createProgram({
                    name: 'Soak Program',
                    rules: [{conditions: [[{sysvar: 'Soak Trigger', value: true, trigger: 'change'}]], destinations: [increment('Soak Count')]}]
                });
                const instance = regaInstance();
                const deadline = Date.now() + (soakSeconds * 1000);
                let iteration = 0;
                let nextSample = 0;
                while (Date.now() < deadline) {
                    await load(iteration);
                    iteration += 1;

                    // (a resource sample every ~2 seconds)
                    if (Date.now() >= nextSample) {
                        const usage = instance.resourceUsage();
                        if (!usage) {
                            throw new Error('ReGaHss is not running anymore after ' + iteration + ' iterations');
                        }

                        samples.push({time: Date.now(), iteration, ...usage});
                        nextSample = Date.now() + 2000;
                    }
                }

                // ReGaHss still executes scripts and ran the programs
                const alive = await exec('Write("alive");');
                alive.should.equal('alive');
                Number(await value('Soak Count')).should.be.above(0);
                this.test.title += ` (${iteration} iterations, ${samples.length} samples)`;
            });

            it('should not leak memory, threads or file descriptors', function () {
                samples.length.should.be.above(3, 'not enough samples');

                // (compare the second half with the first after a warmup)
                const warmup = samples[Math.floor(samples.length / 2)];
                const last = samples.at(-1);
                const report = samples.map(sample => `${((sample.time - samples[0].time) / 1000).toFixed(0)}s: rss ${sample.rss} KiB, ${sample.threads} threads, ${sample.fds} fds`);
                console.log(indent('resource usage:\n' + report.join('\n'), 8));

                // the number of threads and file descriptors must not keep growing
                last.threads.should.be.belowOrEqual(warmup.threads + 2, 'number of threads keeps growing (thread leak)');
                last.fds.should.be.belowOrEqual(warmup.fds + 8, 'number of open file descriptors keeps growing (fd leak)');

                // the resident memory may grow somewhat (caches), but not without
                // bounds (not checked with a preloaded sanitizer runtime: ASan keeps
                // freed memory in its quarantine, so the RSS grows by design)
                if (!regaPreload) {
                    const growth = last.rss - warmup.rss;
                    const limit = Math.max(8192, warmup.rss * 0.25);
                    growth.should.be.below(limit, `resident memory grew by ${growth} KiB after the warmup (possible memory leak)`);
                }
            });
        });

        cleanupTest();
    });
});

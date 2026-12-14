/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// Tests that the resident memory (RSS) of ReGaHss does not grow with the
// requests of /rega.exe whose script variables hold long strings with
// characters escaped for the XML of the response ('<', '>', '&', '"', "'"),
// e.g. HTML in a system variable polled by a client (mediola, ioBroker, Home
// Assistant). From R1.00.0388.0265 to R1.00.0388.0286 the memory of such a
// value was lost with each request: assigning a longer string (the escaped
// value) to a string with allocated memory did not free its previous memory.
// see https://github.com/OpenCCU/OpenCCU/issues/4899

const {
    rega,
    regaLabel,
    regaPreload,
    regaEmulator,
    initTest,
    cleanupTest,
    regaInstance,
    requireRegaVersion
} = require('../lib/helper.js');

require('should');

// requests per round (after a warmup) and length of the strings: with the
// leak each request lost about the length of the string, i.e. ~19 MiB for
// 300 requests of 64 KiB in every round, far above the limit of the growth
const requests = 300;
const warmup = 20;
// The resident memory also grows once in steps which are no leak, e.g. when
// ReGaHss starts another thread or (emulated by qemu) when qemu enlarges its
// own heap and buffers: ~2-5 MiB natively and under qemu, up to 8.3 MiB on a
// busy runner, which hit the first variant measured. A leak grows the memory
// in every round, so the smallest growth of several rounds is checked.
const rounds = 2;
const length = 64 * 1024;
// (same limit as the soak test, test/22-stability.js)
const limitKiB = 8192;
// (emulated ReGaHss is slower)
const slowdown = regaEmulator ? 4 : 1;

/**
 * Returns a string of the given length repeating a part.
 *
 * @param {string} part - part to repeat
 * @returns {string} the string
 */
function repeated(part) {
    return part.repeat(Math.ceil(length / part.length)).slice(0, length);
}

// strings of the system variables: each escaped char on its own, the HTML of
// a calendar (as in the report) and plain text without chars to escape
const values = {
    'Memory LT': repeated('a<b '),
    'Memory GT': repeated('a>b '),
    'Memory AMP': repeated('a&b '),
    'Memory QUOT': repeated('a"b '),
    'Memory APOS': repeated('a\'b '),
    'Memory HTML': repeated('<span style="color: red">12.02.2027 13:00-14:00 Termin &amp; Info</span><br>'),
    'Memory Plain': repeated('12.02.2027 13:00-14:00 Termin Info ')
};

/**
 * Returns a ReGa string literal for a string.
 *
 * @param {string} string - string of the literal
 * @returns {string} the literal
 */
function regaLiteral(string) {
    return '"' + string.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

/**
 * Runs a script repeatedly and returns the growth of the resident memory of
 * ReGaHss in each round of requests after a warmup.
 *
 * @param {string} script - script to run
 * @returns {Promise<number[]>} growth of each round in KiB
 */
async function rssGrowth(script) {
    const instance = regaInstance();
    for (let i = 0; i < warmup; i++) {
        await rega.exec(script);
    }

    const growth = [];
    let before = instance.resourceUsage();
    for (let round = 0; round < rounds; round++) {
        for (let i = 0; i < requests; i++) {
            await rega.exec(script);
        }

        const after = instance.resourceUsage();
        if (!before || !after) {
            throw new Error('ReGaHss is not running anymore');
        }

        growth.push(after.rss - before.rss);
        before = after;
    }

    return growth;
}

/**
 * Checks that the resident memory of ReGaHss does not grow with the requests
 * of a script: the smallest growth of the rounds has to stay below the limit.
 *
 * @param {object} context - mocha context of the test
 * @param {string} script - script to run
 */
async function checkGrowth(context, script) {
    const growth = await rssGrowth(script);
    const smallest = Math.min(...growth);
    context.test.title += ` (${growth.join(' / ')} KiB)`;
    smallest.should.be.below(limitKiB, `resident memory grew by ${growth.join(' / ')} KiB in ${rounds} rounds of ${requests} requests each (memory leak)`);
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: false});

    describe('memory of the variables in the response of /rega.exe', function () {
        before(async function () {
            // fixed in ReGaHss R1.00.0388.0287
            requireRegaVersion(this, 'R1.00.0388.0287');
            const lines = ['object list = dom.GetObject(ID_SYSTEM_VARIABLES);', 'object sv;'];
            for (const [name, value] of Object.entries(values)) {
                lines.push(
                    `sv = dom.CreateObject(OT_VARDP, ${JSON.stringify(name)});`,
                    'list.Add(sv.ID());',
                    'sv.ValueType(ivtString);',
                    'sv.ValueSubType(istChar8859);',
                    `sv.State(${regaLiteral(value)});`
                );
            }

            await rega.exec(lines.join('\n'));
        });

        for (const [name, value] of Object.entries(values)) {
            it(`should return the string of "${name}" in a script variable`, async function () {
                const {objects} = await rega.exec(`string k = dom.GetObject(${JSON.stringify(name)}).Value();`);
                objects.k.should.equal(value);
            });

            it(`should not grow with ${rounds} x ${requests} requests holding the string of "${name}" in a script variable`, async function () {
                // (not checked with a preloaded sanitizer runtime: ASan keeps
                // freed memory in its quarantine, so the RSS grows by design)
                if (regaPreload) {
                    this.skip();
                }

                this.timeout(120_000 * rounds * slowdown);
                await checkGrowth(this, `string k = dom.GetObject(${JSON.stringify(name)}).Value();`);
            });
        }

        it('should not grow with requests writing the HTML string without script variable', async function () {
            if (regaPreload) {
                this.skip();
            }

            this.timeout(120_000 * rounds * slowdown);
            await checkGrowth(this, 'Write(dom.GetObject("Memory HTML").Value());');
        });
    });

    cleanupTest();
});

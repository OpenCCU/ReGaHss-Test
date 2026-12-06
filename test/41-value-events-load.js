/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// Value changes under load: the value event thread of ReGaHss processes the
// value changes of the data points and system variables one after another and
// triggers the programs depending on them. A value change right after the
// creation of a program has to trigger it also while other value changes are
// processed, and many value changes in a short time (e.g. a script setting a
// variable in a loop) must not overflow the buffer of the value changes
// ("Too high events load. Losing elements in ValueEventRingBuffer!"), which
// loses the oldest ones.

const {
    regaLabel,
    initTest,
    cleanupTest,
    regaInstance,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    exec, createSysvars, createProgram, set, until, increment
} = require('../lib/script-helpers.js');

require('should');

// number of programs, each triggered by its own system variable
const programs = 30;
// value changes of the load per execution of its script
const changesPerScript = 20;

// the counters of the programs, e.g. "1,1,1"
const counters = () => exec(`string s = ""; integer i = 0; while (i < ${programs}) { if (i > 0) { s = s # ","; } s = s # dom.GetObject("VL Count " # i).Value().ToInteger(); i = i + 1; } Write(s);`);

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: false, config: {ProgramWorkerThreads: 4}, normalOperation: true});

    describe('programs triggered right after their creation while a script sets a variable in a loop', function () {
        // warnings about lost value changes
        const lost = [];

        // fixed in ReGaHss R1.00.0388.0282
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0282');
        });

        it('should create the system variables', async function () {
            this.timeout(30_000);
            const variables = {'VL Load': 'number'};
            for (let index = 0; index < programs; index++) {
                variables['VL Trigger ' + index] = 'bool';
                variables['VL Count ' + index] = 'number';
            }

            await createSysvars(variables);
        });

        it('should trigger each program by its system variable set right after creating the program', async function () {
            this.timeout(180_000);
            // (the load: a script setting a variable in a loop, executed again and again)
            const untap = regaInstance().log.tap(line => {
                if (/Losing elements in ValueEventRingBuffer/.test(line)) {
                    lost.push(line);
                }
            });
            const state = {loading: true};
            const load = (async () => {
                while (state.loading) {
                    await exec(`object v = dom.GetObject("VL Load"); integer i = 0; while (i < ${changesPerScript}) { v.State(i); i = i + 1; }`);
                }
            })();
            try {
                for (let index = 0; index < programs; index++) {
                    await createProgram({
                        name: 'VL Prg ' + index,
                        rules: [{conditions: [[{sysvar: 'VL Trigger ' + index, value: true, trigger: 'update'}]], destinations: [increment('VL Count ' + index)]}]
                    });
                    await set('VL Trigger ' + index, true);
                }
            } finally {
                state.loading = false;
                await load;
            }

            try {
                await until(counters, Array.from({length: programs}, () => '1').join(','), 15_000);
            } finally {
                untap();
            }
        });

        it('should not lose value changes', function () {
            lost.should.be.empty(lost.length + ' value changes lost, first: ' + lost[0]);
        });
    });

    cleanupTest();
});

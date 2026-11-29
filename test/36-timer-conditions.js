/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop */

// Tests the conditions of programs checking a new time module right after
// dom.RTUpdate(): the timer thread initializes a new time module
// asynchronously, so a condition checking it before was false (with
// "interface pointer are not initialized" in the log). A time module is now
// initialized on demand by the condition, like by Next().

const {
    rega,
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {createSysvars, createProgram, value, sleep} = require('../lib/script-helpers.js');
const {timerScript} = require('../lib/program-builder.js');

require('should');

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // initialize test environment
    initTest(false);

    // fixed in ReGaHss R1.00.0388.0275
    before(function () {
        requireRegaVersion(this, 'R1.00.0388.0275');
    });

    describe('conditions of a new time module right after dom.RTUpdate()', function () {
        it('should check a new time module in its time range as in its time range', async function () {
            this.timeout(60_000);
            await createSysvars({'TC Result': 'string', 'TC Trigger': 'number'});
            const results = [];
            for (let i = 1; i <= 5; i++) {
                // (a full day time module, in its time range all day)
                const {output} = await rega.exec(timerScript({name: 'TC Full Day ' + i, type: 'daily', time: '1970-01-01 01:00:00'}));
                const trigger = {sysvar: 'TC Trigger', value: i};
                await createProgram({
                    name: 'TC Check ' + i,
                    rules: [
                        {conditions: [[{...trigger, trigger: 'update'}, {timer: Number(output), trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TC Result").State("in");'}]},
                        {conditions: [[{...trigger, trigger: 'check'}]], destinations: [{script: 'dom.GetObject("TC Result").State("out");'}]}
                    ]
                });
                // (checked by the program right after dom.RTUpdate())
                await rega.exec(`dom.GetObject("TC Result").State(""); dom.RTUpdate(0); dom.GetObject("TC Trigger").State(${i});`);
                let result = '';
                const deadline = Date.now() + 5000;
                while (result === '' && Date.now() < deadline) {
                    await sleep(50);
                    result = await value('TC Result');
                }

                results.push(result);
            }

            results.should.eql(['in', 'in', 'in', 'in', 'in']);
        });
    });

    // cleanup test environment
    cleanupTest();
});

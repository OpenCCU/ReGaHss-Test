/* global describe, it, before, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, unicorn/no-await-expression-member */

// An interface process may answer a call of ReGaHss with a value of another
// type than the method is specified to return, e.g. getDeviceDescription for
// a device it does not know with an empty string instead of a fault (like the
// BidCos-RF interface of the simulator of this suite, whose BIN-RPC server has
// no faults). ReGaHss read the members of such an answer like those of
// a struct. libXmlRpc throws an XmlRpcException for that, which ReGaHss only
// catches in its XML-RPC server, so that it ended with "terminate called after
// throwing an instance of 'XmlRpc::XmlRpcException'" (SIGABRT), e.g. when the
// device list of the WebUI was opened, which asks for HssType() of every
// device (getDeviceDescription).
// The same applied to listDevices (xmlrpc.ListDevices(), xmlrpc.CreateDevices()),
// to getParamsetDescription (ChnAESActive(true) of a channel) and to the
// descriptions ReGaHss keeps as metadata of the channels and datapoints
// (DEVDESC, MASTERDESC, SPECIAL), which come from the interface processes too.
// Since R1.00.0388.0291 ReGaHss checks the type of these values: an answer of
// an unexpected type is logged and treated like a failed call.

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    waitForRega,
    requireRegaVersion
} = require('../lib/helper.js');
const {exec} = require('../lib/script-helpers.js');

require('should');

const literal = value => JSON.stringify(value);

// device of each simulated interface which the test regadom contains: the
// simulator knows the one of BidCos-RF (BIN-RPC) and answers with a fault
// for the one of HmIP-RF (XML-RPC)
const devices = [
    {
        interface: 'BidCos-RF', protocol: 'BIN-RPC', address: 'BidCoS-RF', type: 'HM-RCV-50'
    },
    {
        interface: 'HmIP-RF', protocol: 'XML-RPC', address: '001F58A992F2A6', type: ''
    }
];

// channel and datapoint of BidCos-RF used for the calls of a channel
const channel = 'BidCoS-RF:1';
const datapoint = 'BidCos-RF.BidCoS-RF:1.PRESS_SHORT';

// values of another type than a struct, with the name of their type in the log of ReGaHss
const noStructs = [
    {title: 'a string', value: 'unexpected', type: 'string'},
    {title: 'an empty string', value: '', type: 'string'},
    {title: 'an integer', value: 42, type: 'int'},
    {title: 'a floating point number', value: 1.5, type: 'double'},
    {title: 'a boolean', value: true, type: 'boolean'},
    {title: 'an array', value: ['unexpected', 42], type: 'array'},
    {title: 'an empty array', value: [], type: 'array'}
];

// values of another type than an array
const noArrays = [
    {title: 'a string', value: 'unexpected', type: 'string'},
    {title: 'an empty string', value: '', type: 'string'},
    {title: 'an integer', value: 42, type: 'int'},
    {title: 'a boolean', value: false, type: 'boolean'},
    {title: 'a struct', value: {ADDRESS: 'unexpected'}, type: 'struct'}
];

const iface = name => simulator().interface(name);

const object = (name, address) => `xmlrpc.GetObjectByHSSAddress(${literal(name)}, ${literal(address)})`;

// HssType() of a device (getDeviceDescription)
const hssType = device => exec(`object o = ${object(device.interface, device.address)}; Write("[" # o.HssType() # "]");`);

// ChnAESActive(true) of the channel (getParamsetDescription of MASTER, then putParamset)
const setAesActive = () => exec(`object o = ${object('BidCos-RF', channel)}; Write(o.ChnAESActive(true));`);

// ID of an interface object
async function interfaceId(name) {
    const id = await exec(`Write(dom.GetObject(${literal(name)}).ID());`);
    Number(id).should.be.above(0);
    return id;
}

// (also fails at once if ReGaHss ended)
async function shouldStillAnswer() {
    (await exec('Write("alive");')).should.equal('alive');
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: true});

    describe('answers of an interface process of an unexpected type', function () {
        // fixed in ReGaHss R1.00.0388.0291
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0291');
        });

        // (the following tests get the answers of the simulator again)
        const restore = method => {
            after(function () {
                for (const item of simulator().interfaces.values()) {
                    delete item.answers[method];
                }
            });
        };

        for (const device of devices) {
            describe(`getDeviceDescription of ${device.interface} (${device.protocol})`, function () {
                restore('getDeviceDescription');

                it('should get the type of the device from its description', async function () {
                    (await hssType(device)).should.equal(`[${device.type}]`);
                });

                for (const {title, value, type} of noStructs) {
                    it(`should keep running if it is answered with ${title}`, async function () {
                        this.timeout(20_000);
                        const id = await interfaceId(device.interface);
                        iface(device.interface).answers.getDeviceDescription = value;
                        (await hssType(device)).should.equal('[]');
                        await waitForRega(new RegExp(String.raw`XMLRPC 'getDeviceDescription': result is of type ${type} instead of struct \(interface: ${id}, `), {timeout: 10_000});
                        await shouldStillAnswer();
                    });
                }

                it('should keep running if the description has no type', async function () {
                    iface(device.interface).answers.getDeviceDescription = {ADDRESS: device.address};
                    (await hssType(device)).should.equal('[]');
                    await shouldStillAnswer();
                });

                it('should use a type of the description which is no string as text', async function () {
                    iface(device.interface).answers.getDeviceDescription = {ADDRESS: device.address, TYPE: 42};
                    (await hssType(device)).should.equal('[42]');
                    iface(device.interface).answers.getDeviceDescription = {ADDRESS: device.address, TYPE: ['unexpected', 42]};
                    (await hssType(device)).should.equal('[{"unexpected",42}]');
                    await shouldStillAnswer();
                });

                it('should get the type of the device from its description again', async function () {
                    delete iface(device.interface).answers.getDeviceDescription;
                    (await hssType(device)).should.equal(`[${device.type}]`);
                });
            });
        }

        describe('getParamsetDescription', function () {
            restore('getParamsetDescription');

            for (const {title, value, type} of noStructs) {
                it(`should keep running if it is answered with ${title}`, async function () {
                    this.timeout(20_000);
                    const id = await interfaceId('BidCos-RF');
                    iface('BidCos-RF').answers.getParamsetDescription = value;
                    (await setAesActive()).should.equal('false');
                    await waitForRega(new RegExp(String.raw`XMLRPC 'getParamsetDescription': result is of type ${type} instead of struct \(interface: ${id}, `), {timeout: 10_000});
                    await shouldStillAnswer();
                });
            }

            it('should keep running if the description of a parameter is no struct', async function () {
                for (const value of ['unexpected', 42, ['unexpected']]) {
                    iface('BidCos-RF').answers.getParamsetDescription = {AES_ACTIVE: value};
                    // eslint-disable-next-line no-await-in-loop
                    (await setAesActive()).should.equal('false');
                }

                await shouldStillAnswer();
            });

            it('should keep running if the operations of a parameter are no number', async function () {
                for (const value of ['unexpected', true, ['unexpected'], {unexpected: 42}]) {
                    iface('BidCos-RF').answers.getParamsetDescription = {AES_ACTIVE: {OPERATIONS: value}};
                    // eslint-disable-next-line no-await-in-loop
                    (await setAesActive()).should.equal('false');
                }

                await shouldStillAnswer();
            });

            it('should still write a writable parameter', async function () {
                this.timeout(20_000);
                iface('BidCos-RF').answers.getParamsetDescription = {AES_ACTIVE: {OPERATIONS: 3}};
                const written = simulator().waitForCall('putParamset', {interface: 'BidCos-RF', timeout: 10_000});
                (await setAesActive()).should.equal('true');
                (await written).params.should.eql([channel, 'MASTER', {AES_ACTIVE: true}]);
            });
        });

        describe('listDevices', function () {
            restore('listDevices');

            const listDevices = id => exec(`Write("[" # xmlrpc.ListDevices(${id}) # "]");`);
            const createDevices = id => exec(`Write(xmlrpc.CreateDevices(${id}));`);

            for (const {title, value, type} of noArrays) {
                it(`should keep running if it is answered with ${title}`, async function () {
                    this.timeout(30_000);
                    const id = await interfaceId('BidCos-RF');
                    iface('BidCos-RF').answers.listDevices = value;
                    const failed = new RegExp(String.raw`XMLRPC 'listDevices': result is of type ${type} instead of array \(interface: ${id}, `);
                    (await listDevices(id)).should.equal('[]');
                    await waitForRega(failed, {timeout: 10_000});
                    (await createDevices(id)).should.equal('false');
                    await waitForRega(failed, {timeout: 10_000});
                    await shouldStillAnswer();
                });
            }

            it('should keep running if a device description is no struct', async function () {
                this.timeout(60_000);
                const id = await interfaceId('BidCos-RF');
                for (const value of ['unexpected', 42, true, ['unexpected']]) {
                    iface('BidCos-RF').answers.listDevices = [value];
                    // eslint-disable-next-line no-await-in-loop
                    (await createDevices(id)).should.equal('false');
                    // eslint-disable-next-line no-await-in-loop
                    await waitForRega(/CreateDevices stopped at a value of an unexpected type: /, {timeout: 10_000});
                }

                await shouldStillAnswer();
            });

            it('should keep running if the address of a device description is no string', async function () {
                this.timeout(60_000);
                const id = await interfaceId('BidCos-RF');
                for (const value of [42, true, ['unexpected'], {unexpected: 42}]) {
                    iface('BidCos-RF').answers.listDevices = [{ADDRESS: value, PARENT: ''}];
                    // eslint-disable-next-line no-await-in-loop
                    (await createDevices(id)).should.equal('false');
                    // eslint-disable-next-line no-await-in-loop
                    await waitForRega(/CreateDevices stopped at a value of an unexpected type: /, {timeout: 10_000});
                }

                await shouldStillAnswer();
            });

            it('should not report a device as completed whose description ends its creation', async function () {
                this.timeout(30_000);
                const id = await interfaceId('BidCos-RF');
                // (the paramsets are no array)
                iface('BidCos-RF').answers.listDevices = [{
                    ADDRESS: 'ZEQ0000058', PARENT: '', TYPE: 'HM-LC-Sw1-Pl', PARAMSETS: 'MASTER'
                }];
                (await createDevices(id)).should.equal('false');
                await waitForRega(/CreateDevices stopped at a value of an unexpected type: /, {timeout: 10_000});
                // (hm_autoconf and the device configuration skip such a device)
                (await exec(`object o = ${object('BidCos-RF', 'ZEQ0000058')}; Write(o.CreatingCompleted());`)).should.equal('false');
            });

            // descriptions of a device with one channel, and of a parameter
            const switchDevice = address => [
                {
                    ADDRESS: address, PARENT: '', TYPE: 'HM-LC-Sw1-Pl', PARAMSETS: ['MASTER'], FLAGS: 1, VERSION: 1, CHILDREN: [address + ':1']
                },
                {
                    ADDRESS: address + ':1', PARENT: address, PARENT_TYPE: 'HM-LC-Sw1-Pl', TYPE: 'SWITCH', PARAMSETS: ['MASTER', 'VALUES'], FLAGS: 1, INDEX: 1, DIRECTION: 2, AES_ACTIVE: 0, VERSION: 1
                }
            ];
            const parameter = (name, members = {}) => ({
                DEFAULT: false, FLAGS: 1, ID: name, MAX: true, MIN: false, OPERATIONS: 7, TAB_ORDER: 0, TYPE: 'BOOL', UNIT: '', ...members
            });
            // number of data points of a channel, of all data points which name it as their
            // channel, and the names of its data points
            const dataPoints = address => exec([
                `object c = ${object('BidCos-RF', address)};`,
                'integer n = 0; string s; string names = "";',
                'foreach (s, dom.GetObject(ID_DATAPOINTS).EnumIDs()) { object dp = dom.GetObject(s); if (dp.Channel() == c.ID()) { n = n + 1; } }',
                'foreach (s, c.DPs().EnumIDs()) { names = names # " " # dom.GetObject(s).Name(); }',
                'Write(c.DPs().Count() # "|" # n # "|" # names);'
            ].join('\n'));

            it('should create no data points from a paramset description with an invalid parameter', async function () {
                this.timeout(60_000);
                const id = await interfaceId('BidCos-RF');
                const address = 'ZEQ0000059';
                iface('BidCos-RF').answers.listDevices = switchDevice(address);
                // (a description which is no struct, and a type which is no string)
                const invalid = {
                    NO_STRUCT: {NO_STRUCT: 'unexpected', STATE: parameter('STATE')},
                    NO_TYPE: {NO_TYPE: parameter('NO_TYPE', {TYPE: 42}), STATE: parameter('STATE')}
                };
                for (const [name, description] of Object.entries(invalid)) {
                    iface('BidCos-RF').answers.getParamsetDescription = ([, paramset]) => (paramset === 'VALUES' ? description : {});
                    // (twice: data points left without a channel were created again by each attempt)
                    for (let attempt = 1; attempt <= 2; attempt++) {
                        // eslint-disable-next-line no-await-in-loop
                        (await createDevices(id)).should.equal('false');
                        // eslint-disable-next-line no-await-in-loop
                        await waitForRega(new RegExp(`invalid description of the parameter '${name}' in the paramset VALUES of ${address}:1 `), {timeout: 10_000});
                        // eslint-disable-next-line no-await-in-loop
                        (await dataPoints(address + ':1')).should.equal('0|0|', name + ', attempt ' + attempt);
                    }
                }

                // (hm_autoconf and the device configuration skip the device)
                (await exec(`object o = ${object('BidCos-RF', address)}; Write(o.CreatingCompleted());`)).should.equal('false');
                await shouldStillAnswer();
            });

            it('should create no data points from such a paramset description of a device announced by the interface', async function () {
                this.timeout(60_000);
                const address = 'ZEQ0000061';
                iface('BidCos-RF').answers.getParamsetDescription = ([, paramset]) => (paramset === 'VALUES'
                    ? {NO_STRUCT: 'unexpected', STATE: parameter('STATE')}
                    : {});
                for (let attempt = 1; attempt <= 2; attempt++) {
                    try {
                        // eslint-disable-next-line no-await-in-loop
                        await iface('BidCos-RF').call('newDevices', [switchDevice(address)]);
                    } catch {
                        // (ReGaHss answers newDevices with a fault)
                    }

                    // eslint-disable-next-line no-await-in-loop
                    await waitForRega(new RegExp(`invalid description of the parameter 'NO_STRUCT' in the paramset VALUES of ${address}:1 `), {timeout: 10_000});
                    // eslint-disable-next-line no-await-in-loop
                    (await dataPoints(address + ':1')).should.equal('0|0|', 'attempt ' + attempt);
                }

                (await exec(`object o = ${object('BidCos-RF', address)}; Write(o.CreatingCompleted());`)).should.equal('false');
                await shouldStillAnswer();
            });

            it('should create the data points once the paramset description is valid', async function () {
                this.timeout(30_000);
                const id = await interfaceId('BidCos-RF');
                const address = 'ZEQ0000059';
                iface('BidCos-RF').answers.getParamsetDescription = ([, paramset]) => (paramset === 'VALUES'
                    ? {NO_TYPE: parameter('NO_TYPE'), STATE: parameter('STATE')}
                    : {});
                (await createDevices(id)).should.equal('true');
                (await dataPoints(address + ':1')).should.equal(`2|2| BidCos-RF.${address}:1.NO_TYPE BidCos-RF.${address}:1.STATE`);
                (await exec(`object o = ${object('BidCos-RF', address)}; Write(o.CreatingCompleted());`)).should.equal('true');
            });

            it('should accept the flags of a parameter as text', async function () {
                this.timeout(30_000);
                const id = await interfaceId('BidCos-RF');
                const address = 'ZEQ0000060';
                iface('BidCos-RF').answers.listDevices = switchDevice(address);
                // (9: visible, with a service message)
                iface('BidCos-RF').answers.getParamsetDescription = ([, paramset]) => (paramset === 'VALUES'
                    ? {FLAGS_NUMBER: parameter('FLAGS_NUMBER', {FLAGS: 9}), FLAGS_TEXT: parameter('FLAGS_TEXT', {FLAGS: '9'})}
                    : {});
                (await createDevices(id)).should.equal('true');
                (await dataPoints(address + ':1')).should.equal(`2|2| BidCos-RF.${address}:1.FLAGS_NUMBER BidCos-RF.${address}:1.FLAGS_TEXT`);
                (await exec(`object o = ${object('BidCos-RF', address)}; Write(o.CreatingCompleted());`)).should.equal('true');
                // (the service messages of both parameters)
                for (const name of ['FLAGS_NUMBER', 'FLAGS_TEXT']) {
                    // eslint-disable-next-line no-await-in-loop
                    (await exec(`object o = dom.GetObject("AL-${address}:1.${name}"); if (o) { Write(o.IsTypeOf(OT_ALARMDP)); } else { Write("missing"); }`)).should.equal('true', name);
                    // eslint-disable-next-line no-await-in-loop
                    (await exec(`Write(dom.GetObject("BidCos-RF.${address}:1.${name}").Visible());`)).should.equal('true', name);
                }

                delete iface('BidCos-RF').answers.getParamsetDescription;
            });

            it('should still know the devices of the interface', async function () {
                this.timeout(30_000);
                const id = await interfaceId('BidCos-RF');
                delete iface('BidCos-RF').answers.listDevices;
                (await listDevices(id)).should.match(/<name>ADDRESS<\/name><value>BidCoS-RF:50<\/value>/);
                (await hssType(devices[0])).should.equal('[HM-RCV-50]');
            });
        });

        describe('descriptions kept as metadata', function () {
            // replaces a description of an object and calls methods reading it
            const withMetadata = (target, name, text, calls) => exec([
                `object o = ${target};`,
                `string sKept = o.MetaData(${literal(name)});`,
                `o.AddMetaData(${literal(name)}, "");`,
                `o.MetaData(${literal(name)}, ${literal(text)});`,
                ...calls.map(call => `Write("[" # o.${call} # "]");`),
                `o.MetaData(${literal(name)}, sKept);`
            ].join('\n'));

            const channelCalls = ['HssType()', 'ChnGroupPartnerId()', 'ChnDirection()', 'ChnAESActive()'];

            it('should read the device description of a channel', async function () {
                (await exec(`object o = ${object('BidCos-RF', channel)}; Write("[" # o.HssType() # "][" # o.ChnDirection() # "][" # o.ChnAESActive() # "]");`))
                    .should.equal('[VIRTUAL_KEY][1][false]');
            });

            for (const text of ['"unexpected"', '""', '42', '1.5', '{"unexpected",42}', '{}']) {
                it(`should keep running if the device description of a channel is ${text}`, async function () {
                    (await withMetadata(object('BidCos-RF', channel), 'DEVDESC', text, channelCalls)).should.equal('[][65535][][false]');
                    await shouldStillAnswer();
                });
            }

            it('should keep running if the members of the device description of a channel are no strings', async function () {
                (await withMetadata(object('BidCos-RF', channel), 'DEVDESC', '[AES_ACTIVE:"unexpected",DIRECTION:{1},GROUP:42,TYPE:42]', channelCalls))
                    .should.equal('[42][65535][{1}][false]');
                (await withMetadata(object('BidCos-RF', channel), 'DEVDESC', '[AES_ACTIVE:[A:1],DIRECTION:[A:1],GROUP:[A:1],TYPE:[A:1]]', channelCalls))
                    .should.equal('[[A:1]][65535][[A:1]][false]');
                await shouldStillAnswer();
            });

            it('should keep running if the description of the paramset MASTER of a channel is no paramset description', async function () {
                for (const text of ['"unexpected"', '42', '{"unexpected",42}', '[AES_ACTIVE:"unexpected"]', '[AES_ACTIVE:{1}]', '[AES_ACTIVE:[OPERATIONS:"unexpected"]]', '[AES_ACTIVE:[OPERATIONS:{1}]]']) {
                    // eslint-disable-next-line no-await-in-loop
                    (await withMetadata(object('BidCos-RF', channel), 'MASTERDESC', text, ['ChnAESOperation()'])).should.equal('[0]', text);
                }

                (await withMetadata(object('BidCos-RF', channel), 'MASTERDESC', '[AES_ACTIVE:[OPERATIONS:3]]', ['ChnAESOperation()'])).should.equal('[3]');
                await shouldStillAnswer();
            });

            it('should skip special values of a datapoint which are no structs', async function () {
                const target = `dom.GetObject(${literal(datapoint)})`;
                (await withMetadata(target, 'SPECIAL', '{"unexpected",42,{1},[ID:"NOT_USED",VALUE:true]}', ['EnumSpecialIDs()', 'GetSpecialValue("unexpected")', 'GetSpecialValue("NOT_USED")']))
                    .should.equal('[NOT_USED][false][true]');
                (await withMetadata(target, 'SPECIAL', '{[ID:"FIRST",VALUE:false],42,[ID:"NOT_USED",VALUE:true]}', ['EnumSpecialIDs()', 'GetSpecialValue("42")', 'GetSpecialValue("NOT_USED")']))
                    .should.equal('[FIRST\tNOT_USED][false][true]');
                await shouldStillAnswer();
            });
        });
    });

    cleanupTest();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const {coverage,gaps} = require('../public/roster-core');
const {validateRoster} = require('../src/roster');
const {renderExtensions} = require('../src/asterisk');
const {defaultConfig} = require('../src/store');
const {configWritePlan} = require('../src/config-write-plan');

const shifts = {'505':[[480,780],[876,1080]],'234':[[480,660],[756,1080]]};
test('Saturday includes standalone extensions only in the overall calendar', () => {
  const {calendarPeople}=require('../public/roster-core');
  const group={id:'11',members:['709','728']};
  const config={queues:[group],extensions:['709','728','780','862'].map(number=>({number,name:number}))};
  const schedule={days:{'2026-12-19':{780:[[480,1080]]}},queues:['11'],onCallOnly:['728']};
  assert.deepEqual(calendarPeople(config,schedule).map(p=>[p.number,p.inQueue]),[['709',true],['780',false]]);
  assert.deepEqual(calendarPeople(config,schedule,group).map(p=>p.number),['709']);
});

test('during an on-call window the scheduled team gets first refusal', () => {
  const condition={id:'weekend',inDestination:'25',inDestinationType:'queue',outDestinationType:'queue',outDestination:'85'};
  const plan=renderExtensions({...defaultConfig,ivr:{...defaultConfig.ivr,timeConditions:[condition]},
    queues:[{id:'85',members:['505']},{id:'25',members:['728']}],
    roster:{...roster,onCallQueue:'25',onCallOnly:['728']}});
  const block=plan.split('[time-condition-weekend]')[1].split('\n\n')[0];
  assert.match(block,/Gosub\(uai-calendar,s,1\)[\s\S]+505[\s\S]+\?s,closed\)[\s\S]+Gosub\(queue-25,s,1\)[\s\S]+Gosub\(queue-85,s,1\)/);
  assert.ok(plan.includes('Set(__UAI_CHECK_SHIFT=oncall)'));
});
const roster = {days:{'2026-12-17':shifts,'2026-12-18':{}},queues:['85'],audio:'custom/escala'};

test('lunch, covered breaks and full days off', () => {
  assert.deepEqual(gaps(coverage(shifts,['505'])),[[0,480],[780,876],[1080,1440]]);
  assert.deepEqual(gaps(coverage(shifts,['505','234'])),[[0,480],[1080,1440]]);
  assert.deepEqual(gaps(coverage({},['505'])),[[0,1440]]);
});
test('invalid dates, audio paths and overlapping shifts are rejected', () => {
  assert.doesNotThrow(()=>validateRoster(roster));
  assert.throws(()=>validateRoster({...roster,days:{'2027-02-29':{}}}));
  assert.throws(()=>validateRoster({...roster,days:{'2027-01-01':{505:[[480,720],[690,1080]]}}}));
  assert.throws(()=>validateRoster({...roster,audio:'custom/../bad'}));
});
test('only calls from the IVR to the selected queue check the date and member', () => {
  const before = {...defaultConfig,queues:['25','85'].map(id=>({id,name:id,members:['505','234']}))};
  const config = {...before,roster};
  const plan = renderExtensions(config);
  assert.equal(configWritePlan(config,before).groups.size,0);
  assert.deepEqual(configWritePlan(config,before).settings,['roster']);
  assert.ok(plan.includes('Set(UAI_FROM_IVR=1)'));
  assert.ok(plan.includes('exten => 20261218,1,Set(UAI_DUTY=-)'));
  const queue = id => plan.split('[queue-'+id+']')[1].split('\n\n')[0];
  assert.ok(!queue('25').includes('uai-calendar'));
  assert.ok(queue('85').includes('UAI_FROM_IVR'));
  assert.ok(queue('85').includes('Playback(custom/escala)'));
  assert.ok(plan.includes('Set(__UAI_CHECK_SHIFT=1)'));
  assert.ok(plan.split('[queue-member]')[1].includes('Gosub(uai-calendar,s,1)'));
  assert.ok(!renderExtensions(before).includes('uai-calendar'));
});

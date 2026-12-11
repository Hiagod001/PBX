const test = require("node:test");
const assert = require("node:assert/strict");
const { WhatsAppDialer, whatsappNumber, whatsappCallFile, whatsappOutcome } = require("../src/whatsapp-dialer");
const { renderExtensions, renderModules } = require("../src/asterisk");
const { defaultConfig } = require("../src/store");
const id = "d6cf5f8e-03ac-44b3-91ae-39f34e7b206c";
function fixture() {
  const campaign = { id: "wa-test", transport: "whatsapp", trunkIds: ["whatsapp-553491660149"], status: "running", destinationType: "extension", destination: "777", intervalSeconds: 3,
    retryAttempts: 1, numbers: [{ number: "3431950861", status: "pending", attempts: 0 }] };
  let data = [campaign];
  const dialer = new WhatsAppDialer({
    readCampaigns: async () => structuredClone(data),
    updateCampaigns: async (mutate) => { data = await mutate(structuredClone(data)); },
    enqueue: async () => {}, finish: (_c, lead, outcome) => { lead.status = outcome.status; lead.lastResult = outcome.label; },
    reports: async () => [], reportForAttempt: () => null
  });
  dialer.settings = async () => ({ audioSocketAddress: "127.0.0.1:3099" });
  dialer.status = async () => ({ connected: true, busy: false, account: "553491660149" });
  return { dialer, data: () => data, config: { extensions: [{ number: "777" }] } };
}

test("WhatsApp preserves the exact phone, never invents a ninth digit, and rejects unsafe call-file values", () => {
  assert.equal(whatsappNumber("34 3195-0861"), "553431950861");
  assert.equal(whatsappNumber("553491660149"), "553491660149");
  assert.throws(() => whatsappNumber("123"));
  const campaign = { id: "wa-test", destinationType: "queue", destination: "equipamentos" };
  const lead = { number: "3431950861", waCallId: id, attemptId: `wa-${id}` };
  const file = whatsappCallFile(campaign, lead);
  assert.match(file, /^Channel: AudioSocket\/127\.0\.0\.1:3099\/.+\/c\(slin\)$/m);
  assert.match(file, /^CallerID: WhatsApp <553431950861>$/m);
  assert.match(file, /^Context: dialer-whatsapp$/m);
  assert.doesNotMatch(file, /DIALER_AUDIO|DIALER_DIGIT/);
  assert.throws(() => whatsappCallFile({ ...campaign, destination: "queue\nChannel: other" }, lead));
  assert.throws(() => whatsappCallFile(campaign, lead, "attacker:9099"));
});

test("a timed-out dispatch is reconciled with the same durable id instead of dialing twice", async () => {
  const { dialer, data, config } = fixture();
  let posts = 0, remote;
  dialer.request = async (route, options) => {
    if (options?.method === "POST") {
      posts++; assert.equal(data()[0].numbers[0].status, "queued");
      remote = { ...options.body, phase: "ringing" }; throw new Error("timeout after acceptance");
    }
    return remote;
  };
  await dialer.tick(config); await dialer.tick(config);
  assert.equal(posts, 1);
  assert.equal(data()[0].numbers[0].attempts, 1);
  assert.equal(data()[0].numbers[0].waCallId, remote.id);
});

test("callbacks are serialized and attach only after recipient acceptance, including while paused", async () => {
  const { dialer, data, config } = fixture();
  let bridges = 0;
  dialer.request = async () => ({});
  dialer.enqueue = async () => { bridges++; };
  await dialer.tick(config);
  const lead = data()[0].numbers[0]; data()[0].status = "paused";
  const record = { id: lead.waCallId, number: "553431950861", phase: "ringing" };
  await dialer.event(record, config); assert.equal(bridges, 0);
  record.phase = "answered";
  await Promise.all([dialer.event(record, config), dialer.event(record, config)]);
  assert.equal(bridges, 1);
  assert.equal(data()[0].numbers[0].waBridgeSubmitted, true);
});

test("an audio-only campaign dispatches without a queue and starts playback only on answer", async () => {
  const { dialer, data } = fixture();
  const config = { extensions: [], queues: [] };
  const campaign = Object.assign(data()[0], { answerMode: "audio_end", destinationType: "queue", destination: "", audio: "custom/cobranca" });
  let posts = 0, bridges = 0;
  dialer.request = async (route, opts) => {
    assert.equal(route, "/internal/calls"); assert.equal(opts.method, "POST"); posts++;
    return { phase: "ringing" };
  };
  dialer.enqueue = async (_config, c, l, address) => {
    const file = whatsappCallFile(c, l, address);
    assert.match(file, /^Setvar: UAI_ANSWER_MODE=audio_end$/m);
    assert.match(file, /^Setvar: UAI_PROMPT=custom\/cobranca$/m);
    assert.match(file, /^Setvar: WA_DESTINATION=$/m);
    bridges++;
  };
  dialer.audioEvidence = async () => "announcement_done";
  await dialer.tick(config);
  assert.equal(posts, 1); assert.equal(bridges, 0);
  const record = {id: data()[0].numbers[0].waCallId, number: whatsappNumber(campaign.numbers[0].number)};
  await dialer.event({...record, phase:"answered"}, config);
  assert.equal(bridges, 1);
  await dialer.event({...record, phase:"ended", answered_at:1, ended_at:2}, config);
  assert.equal(data()[0].numbers[0].lastResult, "Áudio reproduzido até o fim");
});

test("campaigns that transfer still require a configured destination before dispatch", async () => {
  for (const answerMode of ["direct", "audio_transfer"]) {
    const { dialer, data } = fixture();
    Object.assign(data()[0], { answerMode, destinationType: "queue", destination: "missing", audio: "custom/cobranca" });
    dialer.request = async () => assert.fail("invalid queue must not start a call");
    await dialer.tick({queues:[], extensions:[]});
    assert.equal(data()[0].numbers[0].attempts, 0);
  }
});

test("a shared WhatsApp account with one channel cannot dispatch two campaigns concurrently", async () => {
  const { dialer, data, config } = fixture();
  data().push({ ...structuredClone(data()[0]), id: "wa-test-2" });
  let posts = 0;
  dialer.request = async (_route, opts) => { if (opts?.method === "POST") posts++; return { phase: "ringing" }; };
  await dialer.tick(config); await dialer.tick(config);
  assert.equal(posts, 1);
  assert.equal(data().flatMap((c) => c.numbers).filter((l) => l.status === "queued").length, 1);
});

function multiPhoneFixture(limit=5, channels=5) {
  const f=fixture(), c=f.data()[0], posted=[];
  c.maxConcurrent=limit;
  c.numbers=Array.from({length:8},(_,i)=>({number:String(3400000000+i),status:"pending",attempts:0}));
  f.dialer.status=async()=>({connected:true,busy:false,account:"553491660149",maxConcurrent:channels});
  f.dialer.request=async(route,options)=>{
    if(options?.method==="POST"){posted.push(options.body);return {phase:"ringing"};}
    return {...posted.find(call=>route.endsWith(call.id)),phase:"ringing"};
  };
  return {...f,posted};
}

test("a round persists five distinct attempts, counts active calls, then refills only after the interval",async()=>{
  const {dialer,data,config,posted}=multiPhoneFixture();
  await Promise.all([dialer.tick(config),dialer.tick(config)]);
  assert.equal(posted.length,5); assert.equal(new Set(posted.map(x=>x.id)).size,5);
  assert.equal(new Set(posted.map(x=>x.number)).size,5);
  const l=data()[0].numbers[0];
  await dialer.event({id:l.waCallId,number:whatsappNumber(l.number),phase:"ended",result:"declined"},config);
  await dialer.tick(config); assert.equal(posted.length,5);
  data()[0].nextDialAt=new Date(0).toISOString();
  await dialer.tick(config); assert.equal(posted.length,6);
  assert.equal(data()[0].numbers.filter(l=>l.status==="queued").length,5);
});

test("a round respects the campaign, shared trunk and available-agent limits",async()=>{
  for (const [limit,channels,expected] of [[2,5,2],[5,3,3]]) {
    const {dialer,data,config,posted}=multiPhoneFixture(limit,channels);
    await dialer.tick(config); assert.equal(posted.length,expected);
    data().push({...structuredClone(data()[0]),id:"other",nextDialAt:"",numbers:[{number:"3400999999",status:"pending",attempts:0}]});
    await dialer.tick(config);
    assert.equal(posted.length,Math.min(channels,expected+1));
  }
  const {dialer,config,posted}=multiPhoneFixture();
  dialer.capacity=async(_cfg,c)=>Math.max(0,2-c.numbers.filter(l=>l.status==="queued").length);
  await dialer.tick(config); assert.equal(posted.length,2);
});

test("pausing during a round does not dispatch the rest of the batch",async()=>{
  const {dialer,data,config,posted}=multiPhoneFixture(), request=dialer.request;
  dialer.request=async(...args)=>{const result=await request(...args);data()[0].status="paused";return result;};
  await dialer.tick(config); assert.equal(posted.length,1);
  assert.equal(data()[0].numbers.filter(l=>l.attempts===0).length,7);
});

test("busy before sending does not consume an attempt and pause prevents a new dispatch", async () => {
  const { dialer, data, config } = fixture();
  dialer.request = async () => { throw Object.assign(new Error("busy"), { status: 409 }); };
  await dialer.tick(config);
  assert.equal(data()[0].numbers[0].status, "pending");
  assert.equal(data()[0].numbers[0].attempts, 0);
  data()[0].status = "paused";
  dialer.request = async () => { assert.fail("paused campaign must not dial"); };
  await dialer.tick(config);
});

test("WhatsApp results distinguish recipient answer from an actual agent conversation", () => {
  assert.equal(whatsappOutcome({ result: "completed", answered_at: 123 }).status, "answered");
  assert.equal(whatsappOutcome({ result: "completed", answered_at: 123 }, true).status, "accepted");
  assert.equal(whatsappOutcome({ result: "no_answer" }).status, "no_answer");
  assert.equal(whatsappOutcome({ result: "interrupted" }).retryable, false);
  assert.equal(whatsappOutcome({ result: "not_registered" }).retryable, false);
  assert.deepEqual(whatsappOutcome({ result: "declined" }), {status:"canceled",label:"A pessoa recusou a ligação no WhatsApp",retryable:false});
  assert.equal(whatsappOutcome({ result: "busy" }).status, "busy");
  assert.equal(whatsappOutcome({ result: "ended_before_answer" }).status, "canceled");
});

test("late imported agent results correct the report without dialing the customer again", async () => {
  const {dialer,data,config}=fixture();
  Object.assign(data()[0].numbers[0],{status:"answered",attempts:1,attemptId:`wa-${id}`,completedAt:new Date().toISOString()});
  data()[0].status="done";
  dialer.acceptedAttempt=async()=>true;
  dialer.request=async()=>assert.fail("late result must not make a new call");
  await dialer.tick(config);
  assert.equal(data()[0].numbers[0].status,"accepted");
  assert.equal(data()[0].numbers[0].attempts,1);
});

test("WhatsApp reports and extension history show the customer phone instead of the socket or agent", () => {
  const { _test } = require("../server");
  const call = _test.mapDbCdrRow({
    uniqueid: "wa-report", src: "553431950861", dst: "s", channel: `AudioSocket/127.0.0.1:3099/${id}`,
    dstchannel: "PJSIP/web-777-00000001", userfield: `dialer:wa-${id}:answered:553431950861:whatsapp;dialer:wa-${id}:accepted:553431950861:whatsapp`,
    direction: "outbound", trunk: "WhatsApp", accountcode: `wa-${id}`, disposition: "ANSWERED"
  }, 0, { ...defaultConfig, extensions: [{ number: "777", name: "Hiago" }] });
  assert.equal(call.destination, "553431950861");
  assert.equal(call.trunk, "WhatsApp");
  assert.equal(_test.compactExtensionCall(call).customerNumber, "553431950861");
});

test("WhatsApp dialplan records calls and routes only to the exact queue without audio or DTMF", () => {
  const config = structuredClone(defaultConfig);
  const extensions = renderExtensions(config);
  const context = extensions.split("[dialer-whatsapp]")[1].split("[wa-agent-connected]")[0];
  assert.match(context, /Gosub\(record-call/);
  assert.match(context, /Queue\(.+,tT,,,\d+,,,wa-agent-connected\)/);
  assert.doesNotMatch(context, /Background\(|Playback\(|WaitExten\(|Gosub\(queue-/);
  assert.match(extensions, /CDR\(userfield\)=dialer:\$\{WA_ATTEMPT_ID\}:accepted:/);
  assert.match(renderModules(), /load = chan_audiosocket.so/);
});

test('changing the linked account never sends campaigns through the replacement trunk', async () => {
  const { dialer, data, config } = fixture();
  dialer.status = async () => ({connected:true,busy:false,account:'553431950833'});
  let posts=0; dialer.request=async()=>{posts++;return {}};
  await dialer.tick(config);
  assert.equal(posts,0);assert.equal(data()[0].numbers[0].attempts,0);
  data()[0].trunkIds=['whatsapp-553431950833'];
  await dialer.tick(config);assert.equal(posts,1);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const start = source.indexOf('function updateDialerWhatsAppOptions(');
const end = source.indexOf('\n}', start) + 2;
const update = vm.runInNewContext('(' + source.slice(start, end) + ')', {escapeHtml: value => String(value)});
const id = 'whatsapp-553431950780';
const billing = {id, mainNumber:'553431950780', name:'WhatsApp Cobrança — +553431950780', transport:'whatsapp', connected:true};
const other = {...billing,id:'whatsapp-553431950833',name:'WhatsApp',mainNumber:'553431950833'};
function picker(initial='') { return {value:'',dataset:{initial},innerHTML:''}; }

test('opens the saved WhatsApp trunk with readable phone, or leaves a new choice blank', () => {
  const s = picker(id);
  update(s, [billing]);
  assert.equal(s.value,id);
  assert.match(s.innerHTML,/WhatsApp Cobrança · \(34\) 3195-0780 · Conectado/);
  const empty = picker();
  update(empty,[billing]);assert.equal(empty.value,'');
});
test('live status changes keep the selected account and never replace it with another', () => {
  const s = picker(); update(s,[billing,other]); s.value=id;
  update(s,[{...billing,connected:false},other]);
  assert.match(s.innerHTML,/value="whatsapp-553431950780" disabled>[^<]+Desconectado/);
  assert.equal(s.value,id);
  update(s,[other]);assert.match(s.innerHTML,/anterior[^<]+Indisponível/);assert.equal(s.value,id);
  update(s,[billing,other]);assert.doesNotMatch(s.innerHTML,/anterior/);assert.equal(s.value,id);
  s.value=other.id;update(s,[billing,other]);assert.equal(s.value,other.id);
});

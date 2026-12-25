// スマホ側の保存・送信待ち・通信。画面（app.js）はここを通してだけデータに触る。
// ブラウザでも Node（試験用）でも同じファイルが動く。受け付け口は「俺の一日」の Apps Script（gas/core.js の handle）。

function createStore(env) {
  var storage = env.storage, P = 'naze-v1:', flushing = null;

  function read(k) { try { return JSON.parse(storage.getItem(k)); } catch (e) { return null; } }
  function get(k) { return read(P + k); }
  function put(k, v) { storage.setItem(P + k, JSON.stringify(v)); }
  // 読むだけの控えは、入りきらなくても動きを止めない。
  function keep(v) { try { put('data', v); } catch (e) {} }

  // 自分の設定が無ければ、同じ場所で動く「俺の一日」の設定を借りる（読むだけ）。
  function config() {
    var own = get('config'), c = own && own.url && own.key ? own : read('daily-v1:config');
    return c && c.url && c.key ? {url: c.url, key: c.key, from: c === own ? 'own' : 'daily'} : null;
  }
  function setConfig(c) { put('config', {url: String(c.url).trim(), key: String(c.key).trim()}); }

  async function call(action, fields) {
    var c = config();
    var res = await env.fetch(c.url, {method: 'POST', headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify(Object.assign({}, fields, {key: c.key, action: action}))});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function outbox() { return get('outbox') || []; }
  function enqueue(action, fields) { put('outbox', outbox().concat([{n: env.uuid(), at: env.now(), action: action, fields: fields}])); }

  function draft(k, v) {
    var d = get('drafts') || {};
    if (v === undefined) return d[k] || '';
    if (v) d[k] = v; else delete d[k];
    put('drafts', d);
  }
  // 断られて足せなかった文は、入力欄に戻す（書きかけがあれば、その下に足す）。
  function giveBack(it) {
    var f = it.fields, to = it.action === 'whyAdd' ? {q: f.q, guess: f.guess} : it.action === 'deepAdd' ? {deep: f.q, note: f.note} : {};
    if (it.action === 'whyGuess') to['guess:' + f.id] = f.guess;
    Object.keys(to).forEach(function (k) { if (to[k]) draft(k, draft(k) ? draft(k) + '\n' + to[k] : to[k]); });
  }

  // 送信待ちを古い順に送る。通信できない・合言葉が違う時は、消さずに止める。
  function flush() {
    if (flushing) return flushing;
    var mine = (async function () {
      var refused = null;
      while (config() && outbox().length) {
        var it = outbox()[0], r;
        try { r = await call(it.action, it.fields); } catch (e) { return {error: 'offline', refused: refused}; }
        if (!r || (!r.ok && r.error === 'auth')) return {error: (r && r.error) || 'offline', refused: refused};
        if (r.ok) keep(r.data); else if (r.error !== 'none') { refused = r.error; giveBack(it); }   // 'none' は、もう消えているだけ
        put('outbox', outbox().filter(function (x) { return x.n !== it.n; }));
      }
      return {error: null, refused: refused};
    })();
    flushing = mine;
    var clear = function () { if (flushing === mine) flushing = null; };
    mine.then(clear, clear);
    return mine;
  }

  // 送信待ちの変更を、控えの上に重ねて見せる。
  function data() {
    var d = get('data'), ops = outbox();
    if (!d && !ops.length) return null;
    var out = Object.assign({wait: [], asks: [], cards: [], kinds: [], deepWait: [], deeps: [], ops: [], months: []}, d);
    function without(list, id) { return list.filter(function (x) { return x.id !== id; }); }
    function has(list, id) { return list.some(function (x) { return x.id === id; }); }
    function retry(list, id) { return list.map(function (x) { return x.id === id ? Object.assign({}, x, {state: 'wait'}) : x; }); }
    ops.forEach(function (o) {
      var f = o.fields, id = f.id;
      if (o.action === 'whyAdd' && !has(out.wait, id) && !has(out.cards, id)) out.wait = out.wait.concat([{id: id, q: f.q, guess: f.guess, at: o.at, state: 'wait'}]);
      if (o.action === 'whyGuess') {
        var ask = out.asks.filter(function (x) { return x.id === id; })[0];
        if (ask) { out.asks = without(out.asks, id); out.wait = out.wait.concat([Object.assign({}, ask, {guess: f.guess, state: 'wait'})]); }
      }
      if (o.action === 'whyRetry') out.wait = retry(out.wait, id);
      if (o.action === 'whyDel') { out.wait = without(out.wait, id); out.asks = without(out.asks, id); out.cards = without(out.cards, id); }
      if (o.action === 'deepAdd' && !has(out.deepWait, id) && !has(out.deeps, id)) out.deepWait = out.deepWait.concat([{id: id, q: f.q, note: f.note, at: o.at, state: 'wait'}]);
      if (o.action === 'deepRetry') out.deepWait = retry(out.deepWait, id);
      if (o.action === 'deepDel') { out.deepWait = without(out.deepWait, id); out.deeps = without(out.deeps, id); }
      if (o.action === 'opDel') out.ops = without(out.ops, id);
    });
    return out;
  }

  // 最新を取りに行く。取れなければ控えを見せる。
  async function load() {
    if (!config()) return {data: data(), error: 'config'};
    var f = await flush(), r;
    if (f.error) return {data: data(), error: f.error};
    try { r = await call('why', {}); } catch (e) { return {data: data(), error: 'offline'}; }
    if (!r || !r.ok) return {data: data(), error: (r && r.error) || 'offline'};
    keep(r.data);
    return {data: data(), error: null, refused: f.refused};
  }

  function add(action, fields) {
    var id = env.uuid();
    enqueue(action, Object.assign({id: id}, fields));
    return id;
  }
  // まだ送っていない同じものの依頼はやめて、消す依頼だけを送る（送っている最中のものは、サーバーに届いているため）。
  function drop(action, id) {
    put('outbox', outbox().filter(function (o) { return o.fields.id !== id; }));
    enqueue(action, {id: id});
  }

  // 反対意見は、その場で返事をもらう。返事が届かなかった時は、同じ番号で送り直す（2回考えさせない）。
  async function askOp(text) {
    text = String(text).trim();
    if (!config()) return {error: 'config'};
    var p = get('opPending');
    if (!p || p.text !== text) { p = {id: env.uuid(), text: text}; put('opPending', p); }
    var r;
    try { r = await call('opAdd', p); } catch (e) { return {error: 'offline'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'offline'};
    keep(r.data); put('opPending', null);
    return {id: p.id};
  }

  // 「今すぐ調べる」。書いたばかりのものを先に送ってから頼む。返事が切れても、答えはサーバー側で続けて作られる。
  async function askNow(id) {
    if (!config()) return {error: 'config'};
    var f = await flush(), r;
    if (f.error || f.refused) return {error: f.error || f.refused};
    try { r = await call('whyNow', {id: id}); } catch (e) { return {error: 'lost'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'lost'};
    keep(r.data);
    return {id: id};
  }

  return {
    config: config, setConfig: setConfig, data: data, load: load, flush: flush, pending: function () { return outbox().length; },
    draft: draft,
    whyAdd: function (q, guess) { return add('whyAdd', {q: q.trim(), guess: guess.trim()}); },
    whyGuess: function (id, guess) { enqueue('whyGuess', {id: id, guess: guess.trim()}); },
    whyDel: function (id) { drop('whyDel', id); },
    whyRetry: function (id) { enqueue('whyRetry', {id: id}); },
    deepAdd: function (q, note) { return add('deepAdd', {q: q.trim(), note: note.trim()}); },
    deepDel: function (id) { drop('deepDel', id); },
    deepRetry: function (id) { enqueue('deepRetry', {id: id}); },
    opDel: function (id) { drop('opDel', id); },
    askOp: askOp, askNow: askNow
  };
}

if (typeof module !== 'undefined') module.exports = createStore;

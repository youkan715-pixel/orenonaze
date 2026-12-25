// 画面の描画と操作。データは store.js を通してだけ触る。
// 外から来た文字（調べた文・出典の題名など）は必ず textContent で出す。innerHTML には入れない。
(function () {
  'use strict';

  var store = createStore({
    storage: localStorage,
    fetch: function (u, o) { return fetch(u, o); },
    now: function () { return Date.now(); },
    uuid: function () { return crypto.randomUUID(); }
  });

  var TABS = [['today', '今日'], ['why', 'なぜ'], ['deep', '調べ係'], ['op', '反対意見'], ['month', 'レポート'], ['settings', '設定']];
  var MAX = {q: 200, guess: 300, deep: 300, note: 500, op: 1000}, MAX_WAIT = 20, MAX_DEEP = 10, NOW_MS = 6 * 60e3, NO_GUESS = '分からない';
  var ERRORS = {config: '設定で URL と合言葉を入れてください', auth: '合言葉が違います。設定を見てください', offline: '電波がないため、保存済みを表示しています',
    full: '調べ待ちがいっぱいで、書いたものを足せませんでした', limit: '反対意見は1日10回までです。また明日', fail: '考えがまとまりませんでした。少し待って、もう一度押してください',
    bad: '長すぎるか、空の欄があります', nowLimit: '「今すぐ調べる」は1日5回までです。これは夜に調べます', busy: 'いま調べています。もう少し待ってください',
    ordered: 'もう夜の調べに出ています。まもなく届きます', nowFail: '今回は調べられませんでした。「調べ待ち」に残しています',
    lost: '返事が途中で切れました。答えができしだい、ここに出ます'};
  var MARK = {'当たり': '◎ 当たり', 'おしい': '○ おしい', '外れ': '× 外れ'};
  var state = {data: store.data(), loading: false, error: null, note: '', field: '', kind: '', find: '', arm: '', asking: false, opError: '', now: {}};

  // ---------- 部品 ----------

  function el(tag, props) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') node.className = props[k];
      else if (k === 'text') node.textContent = props[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), props[k]);
      else if (props[k] === true) node.setAttribute(k, '');
      else if (props[k] !== false && props[k] != null) node.setAttribute(k, props[k]);
    });
    [].slice.call(arguments, 2).flat(Infinity).forEach(function (kid) {
      if (kid == null || kid === false) return;
      node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    });
    return node;
  }
  function card(title) { return el('section', {class: 'card'}, title ? el('h2', {text: title}) : null, [].slice.call(arguments, 1)); }
  function p(cls, text) { return el('p', {class: cls, text: text}); }
  function btn(cls, text, run, props) { return el('button', Object.assign({type: 'button', class: cls, text: text, onclick: run}, props)); }
  function md(ymd) { var x = ymd.split('-'); return Number(x[1]) + '/' + Number(x[2]); }
  function today() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
  function day(ms) { return new Date(ms + 9 * 3600e3).toISOString().slice(0, 10); }
  function ymName(ym) { var x = ym.split('-'); return x[0] + '年' + Number(x[1]) + '月'; }
  function head(title, back) {
    return el('div', {class: 'head'}, back ? el('a', {class: 'back', href: '#' + back, text: '‹ もどる'}) : null, el('h1', {text: title}), window.themeButton ? themeButton('akari') : null);
  }

  // 書きかけは端末に残す（画面を切りかえても、アプリを閉じても消えない）。
  function area(key, label, max, hint, onType) {
    var t = el('textarea', {'aria-label': label, maxlength: max, placeholder: hint});
    t.value = store.draft(key);
    t.addEventListener('input', function () { store.draft(key, t.value); if (onType) onType(); });
    return t;
  }

  // 「■ 見出し」と「・箇条書き」だけの文章を、見出し・段落・箇条書きにする。
  function prose(text) {
    var box = el('div', {class: 'prose'}), list = null;
    text.replace(/\*\*/g, '').split('\n').forEach(function (line) {
      line = line.trim();
      if (!line) { return; }
      if (/^・/.test(line)) { if (!list) { list = el('ul'); box.appendChild(list); } list.appendChild(el('li', {text: line.slice(1).trim()})); return; }
      list = null;
      if (/^(■|#+ )/.test(line)) box.appendChild(el('h3', {text: line.replace(/^(■|#+)\s*/, '')}));
      else box.appendChild(el('p', {text: line}));
    });
    return box;
  }
  function links(list, title) {
    var ok = (list || []).filter(function (s) { return /^https:\/\//.test(s.url); });
    if (!ok.length) return null;
    return [el('h3', {text: title}), el('ul', {}, ok.map(function (s) { return el('li', {}, el('a', {href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title || s.url})); }))];
  }
  // 2回押すと消える。
  function delBtn(id, label, run) {
    var armed = state.arm === id;
    return btn('btn2', armed ? 'もう一度押すと消えます' : '消す', function () {
      if (!armed) { state.arm = id; render(); return; }
      state.arm = ''; change(run);
    }, {'aria-label': label + ' を消す'});
  }

  // ---------- 動き ----------

  function typing() { var a = document.activeElement; return !!a && /^(TEXTAREA|INPUT)$/.test(a.tagName) && (!!a.value || page()[0] === 'settings'); }
  function refresh() { state.data = store.data(); if (!typing()) render(); }

  function load() {
    state.loading = true;
    return store.load().then(function (r) {
      state.loading = false; state.error = r.error;
      if (r.refused) state.note = ERRORS[r.refused] || '';
      refresh();
    });
  }
  // 変更1件。手元にすぐ出して、あとで送る。
  function change(run) {
    run(); state.note = ''; state.data = store.data(); render();
    store.flush().then(function (f) { state.error = f.error; if (f.refused) state.note = ERRORS[f.refused] || ''; refresh(); });
  }
  // 今すぐ調べる（1〜2分）。待っている間に別のことを書いていたら、画面は動かさない。
  function runNow(id) {
    state.now[id] = true; state.note = ''; state.data = store.data();
    if (document.activeElement) document.activeElement.blur();
    render();
    store.askNow(id).then(function (r) {
      delete state.now[id];
      if (!r.error) { state.data = store.data(); if (page()[0] === 'today' && !typing()) go('why/' + id); else refresh(); return; }
      if (r.error !== 'none') state.note = ERRORS[r.error] || ERRORS.lost;
      return load();
    });
  }
  function searching(w) { return !!state.now[w.id] || !!w.nowAt && Date.now() - w.nowAt < NOW_MS; }
  // 調べている途中でアプリを開き直した時は、できるまで時々見に行く。
  var again = 0;
  function watch() {
    clearTimeout(again);
    if (state.data && state.data.wait.some(function (w) { return !state.now[w.id] && searching(w); }))
      again = setTimeout(function () { if (document.visibilityState === 'visible') load(); }, 15000);
  }
  function go(hash) { if (location.hash === '#' + hash) { render(); window.scrollTo(0, 0); } else location.hash = hash; }

  // ---------- 今日 ----------

  function askCard(x) {
    var key = 'guess:' + x.id, send;
    function check() { send.disabled = !store.draft(key).trim(); }
    var t = area(key, x.co + ' の仮説', MAX.guess, 'たぶん〜だから（まちがっていてよい）', function () { check(); });
    send = btn('btn wide', 'この仮説で調べてもらう', function () { var g = store.draft(key); store.draft(key, ''); change(function () { store.whyGuess(x.id, g); }); });
    check();
    return card('会社のなぜ・' + x.co,
      x.news ? p('sub', x.news) : null, p('dq', x.q), t, send,
      el('div', {class: 'acts'},
        btn('btn2', '「分からない」で調べる', function () { store.draft(key, ''); change(function () { store.whyGuess(x.id, NO_GUESS); }); }),
        btn('btn2', 'とばす', function () { store.draft(key, ''); change(function () { store.whyDel(x.id); }); })),
      p('sub', '書いた日だけ、夜に調べて次の朝に答えが出ます。'),
      (x.sources || []).filter(function (s) { return /^https:\/\//.test(s.url); }).slice(0, 1).map(function (s) {
        return el('p', {class: 'sub'}, '元の話：', el('a', {href: s.url, target: '_blank', rel: 'noopener noreferrer', text: s.title || s.url})); }));
  }

  function whyInput(d) {
    var full = d && d.wait.length >= MAX_WAIT, add, now;
    function check() { add.disabled = now.disabled = full || !store.draft('q').trim() || !store.draft('guess').trim(); }
    var q = area('q', 'なぜ', MAX.q, '例：電車は雨の日になぜ遅れる？', function () { check(); });
    var g = area('guess', '仮説', MAX.guess, 'たぶん〜だから（まちがっていてよい）', function () { check(); });
    function take() {
      var a = store.draft('q'), b = store.draft('guess');
      store.draft('q', ''); store.draft('guess', '');
      return store.whyAdd(a, b);
    }
    add = btn('btn wide', '書きとめる（朝に答え）', function () { change(take); });
    now = btn('btn2 wide', '今すぐ調べる（1〜2分）', function () { runNow(take()); });
    check();
    return card('なぜ？', q, p('sub', '答えを読む前に、自分の仮説を書く'), g,
      btn('btn2 wide', '仮説は「分からない」にする', function () { store.draft('guess', NO_GUESS); g.value = NO_GUESS; check(); }), add, now,
      p('sub', full ? '調べ待ちがいっぱいです（' + MAX_WAIT + '件）。答えが出てから書いてください。'
        : '夜に調べて、朝に答えが出ます（1晩に5件まで）。急ぐ時だけ「今すぐ調べる」（1日5回まで・費用は夜の約2倍）。書いた文は Claude とウェブ検索に送られます。人の名前など、送りたくないことは書かないでください。'));
  }

  function row(hash, title, sub) { return el('a', {class: 'row', href: '#' + hash}, el('strong', {text: title}), el('span', {class: 'sub', text: sub})); }
  function whyRow(x) {
    var m = x.card.check && x.card.check.mark;
    return row('why/' + x.id, x.q, md(x.doneDate) + (x.co ? '・' + x.co : '') + '・型：' + x.card.kind.name + (m ? '・' + MARK[m] : ''));
  }
  function deepRow(x) { return row('deep/' + x.id, x.q, md(x.doneDate) + '・調べ係のレポート'); }
  function monthRow(x) { return row('month/' + x.ym, ymName(x.ym) + 'の自分', md(x.upto) + ' までの記録から'); }

  function todayPage(d) {
    var t = today(), out = [head('俺のなぜ')], fresh = [];
    if (d) {
      d.months.concat().forEach(function (x) { if (x.doneDate === t) fresh.push(monthRow(x)); });
      d.deeps.forEach(function (x) { if (x.doneDate === t) fresh.push(deepRow(x)); });
      d.cards.forEach(function (x) { if (x.doneDate === t) fresh.push(whyRow(x)); });
      if (fresh.length) out.push(card('今日届いた答え ' + fresh.length + '件', fresh));
      d.asks.slice(0, 1).forEach(function (x) { out.push(askCard(x)); });
    }
    out.push(whyInput(d));
    if (d) {
      d.asks.slice(1).forEach(function (x) { out.push(askCard(x)); });
      if (d.wait.length) out.push(waitCard(d.wait, 'なぜの調べ待ち', 'whyRetry', 'whyDel'));
    }
    return out;
  }

  function waitCard(list, title, retry, del) {
    return card(title + ' ' + list.length + '件', list.map(function (w) {
      return el('div', {class: 'item'}, el('strong', {text: w.q}), p('sub', w.co ? w.co + '・仮説：' + w.guess : w.guess !== undefined ? '仮説：' + w.guess : w.note || ''),
        w.state === 'fail' ? p('sub warn', '調べられませんでした') : null,
        searching(w) ? el('p', {class: 'sub', role: 'status', text: '調べています…（1〜2分。ほかのページを見ていても大丈夫です）'}) : null,
        el('div', {class: 'acts end'},
          del === 'whyDel' && w.state === 'wait' && !searching(w) ? btn('btn2', '今すぐ調べる', function () { runNow(w.id); }, {'aria-label': w.q + ' を今すぐ調べる'}) : null,
          w.state === 'fail' ? btn('btn2', 'もう一度', function () { change(function () { store[retry](w.id); }); }, {'aria-label': w.q + ' をもう一度調べる'}) : null,
          delBtn(w.id, w.q, function () { store[del](w.id); })));
    }));
  }

  // ---------- なぜ ----------

  function whyPage(d) {
    var out = [head('なぜ')], c = card('たまったなぜ ' + d.cards.length + '件');
    out.push(c);
    if (!d.cards.length) { c.appendChild(p('none', 'まだありません。「今日」で書きとめた次の朝に、ここへ答えがたまります。')); return out; }
    var fields = [];
    d.cards.forEach(function (x) { if (fields.indexOf(x.card.field) < 0) fields.push(x.card.field); });
    if (d.cards.some(function (x) { return x.co; })) fields.unshift('会社');
    if (fields.indexOf(state.field) < 0) state.field = '';
    c.appendChild(el('div', {class: 'chips', role: 'group', 'aria-label': '分野でしぼる'}, [''].concat(fields).map(function (f) {
      return btn('chip', f || 'すべて', function () { state.field = f; render(); }, {'aria-pressed': state.field === f ? 'true' : 'false'}); })));
    if (state.kind) c.appendChild(btn('btn2 wide', '型「' + state.kind + '」だけ表示中 ✕ やめる', function () { state.kind = ''; render(); }));
    var find = el('input', {type: 'search', 'aria-label': 'さがす', placeholder: 'さがす（言葉・型・会社）'}), list = el('div');
    find.value = state.find;
    function fill() {
      var word = state.find.trim().toLowerCase(), hits = d.cards.filter(function (x) {
        if (state.field && (state.field === '会社' ? !x.co : x.card.field !== state.field)) return false;
        if (state.kind && x.card.kind.name !== state.kind) return false;
        return !word || (x.q + ' ' + x.card.answer + ' ' + x.card.kind.name + ' ' + (x.co || '')).toLowerCase().indexOf(word) >= 0;
      });
      list.replaceChildren.apply(list, hits.length ? hits.map(whyRow) : [p('none', '当てはまるものがありません')]);
    }
    find.addEventListener('input', function () { state.find = find.value; fill(); });
    fill();
    c.appendChild(find); c.appendChild(list);
    if (d.kinds.length > 1) out.push(card('よく出た型', el('div', {class: 'chips'}, d.kinds.slice(0, 12).map(function (k) {
      return btn('chip', k.name + ' ' + k.n, function () { state.kind = state.kind === k.name ? '' : k.name; state.field = ''; state.find = ''; render(); window.scrollTo(0, 0); },
        {'aria-pressed': state.kind === k.name ? 'true' : 'false'}); }))));
    return out;
  }

  // カード1枚。上から、答え → 答え合わせ → 3段ほり下げ → 型 → ほかの場面 → 分かっていないこと → 次のなぜ → 出典。
  function whyDetail(d, x) {
    var k = x.card, same = d.cards.filter(function (y) { return y.card.kind.name === k.kind.name; }).length;
    return [head('なぜ', 'why'), el('section', {class: 'card prose'},
      p('sub', md(x.doneDate) + '・' + k.field + (x.co ? '・' + x.co : '')), p('dq', x.q), x.news ? p('sub', x.news) : null, p('da', k.answer),
      k.check && k.check.mark ? [el('h3', {text: '仮説の答え合わせ'}), p('sub', 'あなたの仮説：' + x.guess), el('p', {}, el('b', {text: MARK[k.check.mark] + '　'}), k.check.note)] : null,
      el('h3', {text: '3段ほり下げ'}), el('ol', {}, k.steps.map(function (s) { return el('li', {}, el('b', {text: s.q}), el('br'), s.a); })),
      el('h3', {text: '型（根っこの考え方）'}), el('p', {}, el('b', {text: k.kind.name}), '　' + k.kind.desc),
      same > 1 ? btn('btn2 wide', '同じ型のなぜを見る（' + same + '件）', function () { state.kind = k.kind.name; state.field = ''; state.find = ''; go('why'); }) : null,
      el('h3', {text: '同じ型が出るほかの場面'}), el('ul', {}, k.others.map(function (s) { return el('li', {text: s}); })),
      el('h3', {text: 'まだ分かっていないこと・別の見方'}), el('p', {text: k.unknown}),
      el('h3', {text: '次のなぜ（押すと入力欄に入ります）'}), k.next.map(function (s) {
        return btn('btn2 wide left', s, function () { store.draft('q', s.slice(0, MAX.q)); store.draft('guess', ''); go('today'); }); }),
      links(k.sources, k.cited === false ? '調べたページ（本文からの引用はなし）' : '出典'),
      el('div', {class: 'acts end'},
        btn('btn2', '調べ係にもっと頼む', function () { store.draft('deep', x.q.slice(0, MAX.deep)); go('deep'); }),
        delBtn(x.id, x.q, function () { store.whyDel(x.id); go('why'); })))];
  }

  // ---------- 夜の調べ係 ----------

  function deepPage(d) {
    var full = d.deepWait.length >= MAX_DEEP, add;
    function check() { add.disabled = full || !store.draft('deep').trim(); }
    var q = area('deep', '大きな問い', MAX.deep, '例：日本の会社の給料は、なぜ長い間上がらなかった？', function () { check(); });
    var n = area('note', '知りたい理由', MAX.note, '知りたい理由・しぼりたい所（なくてもよい）');
    add = btn('btn wide', '今夜の予約に入れる', function () {
      var a = store.draft('deep'), b = store.draft('note');
      store.draft('deep', ''); store.draft('note', '');
      change(function () { store.deepAdd(a, b); });
    });
    check();
    return [head('夜の調べ係'),
      card('大きな問いを頼む', q, n, add, p('sub', full ? '予約がいっぱいです（' + MAX_DEEP + '件）。' : '一晩に1本ずつ、いくつも資料を読みくらべて、長めのレポートにします（月15本まで）。')),
      d.deepWait.length ? waitCard(d.deepWait, '予約中', 'deepRetry', 'deepDel') : null,
      card('できたレポート ' + d.deeps.length + '本', d.deeps.length ? d.deeps.map(deepRow) : p('none', 'まだありません。'))];
  }
  function deepDetail(x) {
    return [head('調べ係のレポート', 'deep'), el('section', {class: 'card'}, p('sub', md(x.doneDate)), p('dq', x.q), x.note ? p('sub', x.note) : null,
      prose(x.report.text), el('div', {class: 'prose'}, links(x.report.sources, x.report.cited === false ? '調べたページ' : '出典')),
      el('div', {class: 'acts end'}, delBtn(x.id, x.q, function () { store.deepDel(x.id); go('deep'); })))];
  }

  // ---------- 反対意見係 ----------

  function opPage(d) {
    var send;
    function check() { send.disabled = state.asking || !store.draft('op').trim(); }
    var t = area('op', '自分の意見', MAX.op, '例：大学のうちは、アルバイトより資格の勉強に時間を使うべきだ。なぜなら〜', function () { check(); });
    send = btn('btn wide', state.asking ? '反対意見を考えています…（30秒ほど）' : '反対してもらう', function () {
      var text = store.draft('op');
      state.asking = true; state.opError = ''; if (document.activeElement) document.activeElement.blur(); render();
      store.askOp(text).then(function (r) {
        state.asking = false; state.data = store.data();
        if (r.error) { state.opError = r.error === 'offline' ? '返事が届きませんでした。もう一度押すと、続きから受け取ります' : ERRORS[r.error] || ERRORS.fail; render(); return; }
        if (store.draft('op') === text) store.draft('op', '');
        if (page()[0] === 'op') go('op/' + r.id); else render();
      });
    });
    t.disabled = state.asking; check();
    return [head('反対意見係'), card('自分の意見を書く', t, send, state.opError ? p('sub warn', state.opError) : null,
        p('sub', 'いちばん強い反論・見落とし・より強い言い方を、その場で返します（1日10回まで）。')),
      card('これまでの意見 ' + d.ops.length + '件', d.ops.length ? d.ops.map(function (x) {
        return row('op/' + x.id, x.text.length > 60 ? x.text.slice(0, 60) + '…' : x.text, md(x.date)); }) : p('none', 'まだありません。'))];
  }
  function opDetail(x) {
    var o = x.out;
    return [head('反対意見', 'op'), el('section', {class: 'card prose'}, p('sub', md(x.date) + '・あなたの意見'), p('own', x.text),
      el('h3', {text: 'いちばん強い反論'}), p('da', o.strongest),
      el('h3', {text: '見落としていそうなこと'}), el('ul', {}, o.holes.map(function (s) { return el('li', {text: s}); })),
      el('h3', {text: '反論を受けて、より強くした言い方'}), el('p', {text: o.stronger}),
      el('h3', {text: '次に自分へ聞くこと'}), el('p', {text: o.question}),
      btn('btn wide', '意見を書き直して、もう一度', function () { store.draft('op', x.text); go('op'); }),
      el('div', {class: 'acts end'},
        btn('btn2', '強くした言い方で、もう一度', function () { store.draft('op', o.stronger); go('op'); }),
        delBtn(x.id, 'この意見', function () { store.opDel(x.id); go('op'); })))];
  }

  // ---------- 月1の自分レポート ----------

  function monthPage(d) {
    return [head('自分レポート'), card('月ごとのレポート', d.months.length ? d.months.map(monthRow) : p('none', 'まだありません。毎月1日の朝に、前の月の分ができます。'),
      p('sub', '毎月1日の夜に、前の月の「なぜと仮説・意見と反論・習慣の時間・ふりかえりのメモ・費目ごとの支出」を Claude に渡して作ります。予定の名前・口座の残高・店の名前は渡しません。'))];
  }
  function monthEnd(ym) { return new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10); }
  function monthDetail(x) {
    return [head(ymName(x.ym) + 'の自分', 'month'), el('section', {class: 'card'},
      p('sub', x.upto < monthEnd(x.ym) ? '途中まで（' + md(x.upto) + ' までの記録）。次の月の1日に、1か月分で作り直します。' : '1か月分の記録から'), prose(x.text))];
  }

  // ---------- 設定 ----------

  function settingsPage() {
    var c = store.config() || {url: '', key: ''};
    var url = el('input', {id: 'cfg-url', type: 'url', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false'});
    var key = el('input', {id: 'cfg-key', type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false'});
    url.value = c.url; key.value = c.key;
    var n = store.pending();
    return [head('設定'), card('つなぎ先', p('sub', c.from === 'daily' ? '「俺の一日」の設定をそのまま使っています。何もしなくて大丈夫です。' : '「俺の一日」と同じ URL と合言葉を入れます。'),
      el('form', {class: 'form', onsubmit: function (e) { e.preventDefault(); store.setConfig({url: url.value, key: key.value}); load(); go('today'); }},
        el('label', {for: 'cfg-url', text: 'URL（Google Apps Script のウェブアプリ）'}), url, el('label', {for: 'cfg-key', text: '合言葉'}), key,
        el('button', {type: 'submit', class: 'btn wide', text: '保存'})),
      p('sub', 'URL と合言葉は、このスマホの中にだけ保存されます。')),
      card('送信待ち', p('none', n ? n + '件（つながった時に送ります）' : 'ありません'))];
  }

  // ---------- 全体 ----------

  function page() {
    var h = location.hash.slice(1).split('/'), known = TABS.some(function (t) { return t[0] === h[0]; });
    return known ? [h[0], decodeURIComponent(h[1] || '')] : ['today', ''];
  }

  function body() {
    var h = page(), tab = h[0], id = h[1], d = state.data;
    if (tab === 'settings') return settingsPage();
    if (!store.config()) return [head('俺のなぜ'), p('msg', ERRORS.config), btn('btn wide', '設定をひらく', function () { go('settings'); })];
    if (tab === 'today') return todayPage(d);
    if (!d) return [head(TABS.filter(function (t) { return t[0] === tab; })[0][1]), p('msg', state.loading ? '読み込み中…' : ERRORS[state.error] || ERRORS.offline)];
    function find(list, k) { return id && list.filter(function (x) { return x[k] === id; })[0]; }
    var x = tab === 'why' ? find(d.cards, 'id') : tab === 'deep' ? find(d.deeps, 'id') : tab === 'op' ? find(d.ops, 'id') : find(d.months, 'ym');
    if (tab === 'why') return x ? whyDetail(d, x) : whyPage(d);
    if (tab === 'deep') return x ? deepDetail(x) : deepPage(d);
    if (tab === 'op') return x ? opDetail(x) : opPage(d);
    return x ? monthDetail(x) : monthPage(d);
  }

  function render() {
    var view = document.getElementById('view'), a = document.activeElement, focus = a && view.contains(a) && a.getAttribute('aria-label');
    var parts = body(), n = store.pending(), msg = state.error && state.error !== 'config' ? ERRORS[state.error] || ERRORS.offline : '';
    if (state.note || msg || n) parts.splice(1, 0, el('p', {class: 'badge', role: 'status', text: [state.note, msg, n ? '送信待ち ' + n + '件' : ''].filter(Boolean).join('　')}));
    view.replaceChildren.apply(view, parts.filter(Boolean));
    watch();
    var tab = page()[0], tabs = document.getElementById('tabs');
    tabs.replaceChildren.apply(tabs, TABS.map(function (t) { return el('a', {href: '#' + t[0], 'aria-current': tab === t[0] ? 'page' : null, text: t[1]}); }));
    if (focus) { var again = view.querySelector('[aria-label="' + CSS.escape(focus) + '"]'); if (again) again.focus(); }
  }

  window.addEventListener('hashchange', function () { state.arm = ''; render(); window.scrollTo(0, 0); });
  window.addEventListener('online', load);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  render();
  if (store.config()) load();
})();

(function () {
  'use strict';

  var page = document.querySelector('.search-page');
  if (!page) return;

  var indexUrl = page.getAttribute('data-search-index') || '/search.json';
  var form = document.getElementById('search-form');
  var input = document.getElementById('search-input');
  var statusEl = document.getElementById('search-status');
  var resultsEl = document.getElementById('search-results');

  var index = null;
  var loading = null;
  var timer = null;

  function loadIndex() {
    if (index) return Promise.resolve(index);
    if (loading) return loading;
    loading = fetch(indexUrl, { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        index = data.map(function (item) {
          var tags = item.tags || [];
          return {
            item: item,
            title: (item.title || '').toLowerCase(),
            tags: tags.join(' ').toLowerCase(),
            desc: (item.description || '').toLowerCase(),
            content: (item.content || '').toLowerCase()
          };
        });
        return index;
      });
    return loading;
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function countOccurrences(hay, needle) {
    var n = 0, pos = 0;
    while ((pos = hay.indexOf(needle, pos)) !== -1) { n++; pos += needle.length; }
    return n;
  }

  function search(query) {
    var q = query.trim().toLowerCase();
    if (!q) return [];
    var terms = q.split(/\s+/).filter(Boolean);
    var out = [];
    index.forEach(function (e) {
      var score = 0;
      for (var i = 0; i < terms.length; i++) {
        var t = terms[i];
        var s = 0;
        if (e.title.indexOf(t) !== -1) s += 10;
        if (e.tags.indexOf(t) !== -1) s += 6;
        if (e.desc.indexOf(t) !== -1) s += 4;
        var c = countOccurrences(e.content, t);
        if (c > 0) s += 1 + Math.min(c, 5) * 0.2;
        if (s === 0) return;
        score += s;
      }
      if (terms.length > 1 && e.title.indexOf(q) !== -1) score += 15;
      out.push({ item: e.item, score: score });
    });
    out.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return (b.item.date || '').localeCompare(a.item.date || '');
    });
    return out;
  }

  function appendHighlighted(parent, text, terms) {
    if (!terms.length) { parent.appendChild(document.createTextNode(text)); return; }
    var re = new RegExp('(' + terms.map(escapeRegExp).join('|') + ')', 'gi');
    var parts = text.split(re);
    parts.forEach(function (part, i) {
      if (!part) return;
      if (i % 2 === 1) {
        var m = document.createElement('mark');
        m.textContent = part;
        parent.appendChild(m);
      } else {
        parent.appendChild(document.createTextNode(part));
      }
    });
  }

  function snippet(item, terms) {
    var content = item.content || '';
    var lower = content.toLowerCase();
    var first = -1;
    for (var i = 0; i < terms.length; i++) {
      var p = lower.indexOf(terms[i]);
      if (p !== -1 && (first === -1 || p < first)) first = p;
    }
    if (first === -1) return item.description || content.slice(0, 180);
    var start = Math.max(0, first - 60);
    var end = Math.min(content.length, start + 180);
    return (start > 0 ? '\u2026' : '') + content.slice(start, end) + (end < content.length ? '\u2026' : '');
  }

  function render(results, query) {
    while (resultsEl.firstChild) resultsEl.removeChild(resultsEl.firstChild);
    var terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    results.forEach(function (r) {
      var item = r.item;
      var li = document.createElement('li');
      li.className = 'search-result-item';

      var head = document.createElement('div');
      head.className = 'search-result-meta';
      var a = document.createElement('a');
      a.href = item.url;
      if (/^https?:\/\//i.test(item.url)) a.rel = 'noopener noreferrer';
      a.textContent = item.title;
      head.appendChild(a);
      var badge = document.createElement('span');
      badge.className = 'search-badge';
      badge.textContent = item.type === 'app' ? 'App' : 'Post';
      head.appendChild(document.createTextNode(' '));
      head.appendChild(badge);
      if (item.type === 'post' && item.date) {
        var time = document.createElement('time');
        time.setAttribute('datetime', item.date);
        time.textContent = ' ' + item.date;
        head.appendChild(time);
      }
      li.appendChild(head);

      var p = document.createElement('p');
      p.className = 'search-snippet';
      appendHighlighted(p, snippet(item, terms), terms);
      li.appendChild(p);

      if (item.tags && item.tags.length && item.type === 'post') {
        var tags = document.createElement('p');
        tags.className = 'search-tags';
        tags.textContent = 'Tags: ' + item.tags.join(', ');
        li.appendChild(tags);
      }
      resultsEl.appendChild(li);
    });
  }

  function run(query) {
    var q = query.trim();
    if (!q) {
      while (resultsEl.firstChild) resultsEl.removeChild(resultsEl.firstChild);
      statusEl.textContent = '';
      return Promise.resolve();
    }
    statusEl.textContent = 'Searching\u2026';
    return loadIndex().then(function () {
      var results = search(q);
      render(results, q);
      statusEl.textContent = results.length
        ? 'Showing ' + results.length + (results.length === 1 ? ' result' : ' results') + ' for "' + q + '"'
        : 'No results found for "' + q + '"';
    }).catch(function () {
      statusEl.textContent = 'Search is unavailable right now. Please try again later.';
    });
  }

  function syncUrl(q) {
    if (!window.history || !history.replaceState) return;
    var url = new URL(window.location.href);
    if (q) url.searchParams.set('q', q); else url.searchParams.delete('q');
    history.replaceState(null, '', url.toString());
  }

  input.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(function () {
      syncUrl(input.value.trim());
      run(input.value);
    }, 150);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearTimeout(timer);
    syncUrl(input.value.trim());
    run(input.value);
  });

  var initial = new URLSearchParams(window.location.search).get('q');
  if (initial) {
    input.value = initial;
    run(initial);
  }
})();

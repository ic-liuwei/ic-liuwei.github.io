(function () {
  'use strict';

  var doc = document;
  var rootMeta = doc.querySelector('meta[name="site-root"]');
  var siteRoot = rootMeta ? rootMeta.getAttribute('content') : '/';

  /* ---------------------------------------------------------------- theme */

  var themeToggle = doc.querySelector('[data-theme-toggle]');

  function setTheme(theme) {
    doc.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch (e) {}
    if (themeToggle) {
      themeToggle.setAttribute('aria-label', theme === 'dark' ? '切换浅色模式' : '切换深色模式');
    }
  }

  if (themeToggle) {
    themeToggle.setAttribute(
      'aria-label',
      doc.documentElement.dataset.theme === 'dark' ? '切换浅色模式' : '切换深色模式'
    );
    themeToggle.addEventListener('click', function () {
      setTheme(doc.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }

  /* ------------------------------------------------------------- progress */

  var progressBar = doc.querySelector('[data-read-progress]');
  var article = doc.querySelector('.post-content');

  if (progressBar && article) {
    var updateProgress = function () {
      var rect = article.getBoundingClientRect();
      var total = article.offsetHeight - window.innerHeight;
      var scrolled = -rect.top;
      var ratio = total > 0 ? Math.min(1, Math.max(0, scrolled / total)) : 0;
      progressBar.style.transform = 'scaleX(' + ratio + ')';
    };
    updateProgress();
    window.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', updateProgress);
  }

  /* ------------------------------------------------------------------ TOC */

  var tocLinks = Array.prototype.slice.call(doc.querySelectorAll('.post-toc a[href^="#"]'));
  if (tocLinks.length) {
    var headings = tocLinks
      .map(function (link) {
        var id = decodeURIComponent(link.getAttribute('href').slice(1));
        return doc.getElementById(id);
      })
      .filter(Boolean);

    var onScroll = function () {
      var offset = 120;
      var current = null;
      headings.forEach(function (heading) {
        if (heading.getBoundingClientRect().top <= offset) current = heading;
      });
      tocLinks.forEach(function (link) {
        var active = current && decodeURIComponent(link.getAttribute('href').slice(1)) === current.id;
        link.style.color = active ? 'var(--accent)' : '';
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ------------------------------------------------------------- code copy */

  doc.querySelectorAll('figure.highlight').forEach(function (figure) {
    var codeCell = figure.querySelector('.code pre') || figure.querySelector('pre');
    if (!codeCell) return;

    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'code-copy';
    button.textContent = 'COPY';

    button.addEventListener('click', function () {
      var text = codeCell.innerText;
      var done = function (ok) {
        button.textContent = ok ? 'COPIED' : 'FAILED';
        button.classList.toggle('is-copied', ok);
        setTimeout(function () {
          button.textContent = 'COPY';
          button.classList.remove('is-copied');
        }, 1600);
      };

      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      } else {
        var area = doc.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        doc.body.appendChild(area);
        area.select();
        try { done(doc.execCommand('copy')); } catch (e) { done(false); }
        doc.body.removeChild(area);
      }
    });

    figure.appendChild(button);
  });

  /* ---------------------------------------------------------------- tables */

  doc.querySelectorAll('.post-content table').forEach(function (table) {
    if (table.parentElement.classList.contains('table-wrap')) return;
    var wrapper = doc.createElement('div');
    wrapper.className = 'table-wrap';
    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });

  /* ---------------------------------------------------------------- search */

  var overlay = doc.querySelector('[data-search-overlay]');
  if (!overlay) return;

  var input = overlay.querySelector('[data-search-input]');
  var results = overlay.querySelector('[data-search-results]');
  var closeButton = overlay.querySelector('[data-search-close]');
  var closeTargets = doc.querySelectorAll('[data-search-close]');
  var openers = doc.querySelectorAll('[data-search-open]');
  var entries = null;
  var loading = null;
  var lastFocused = null;

  var hint = function (text) {
    results.innerHTML = '';
    var p = doc.createElement('p');
    p.className = 'search-hint';
    p.textContent = text;
    results.appendChild(p);
  };

  var loadIndex = function () {
    if (entries) return Promise.resolve(entries);
    if (loading) return loading;

    loading = fetch(siteRoot + 'search.xml')
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (xml) {
        var parsed = new DOMParser().parseFromString(xml, 'text/xml');
        entries = Array.prototype.slice.call(parsed.querySelectorAll('entry')).map(function (entry) {
          var read = function (tag) {
            var node = entry.querySelector(tag);
            return node ? node.textContent : '';
          };
          var title = read('title');
          var content = read('content');
          var plain = doc.createElement('div');
          plain.innerHTML = content;
          var tags = read('tags');
          return {
            title: title,
            url: read('url'),
            tags: tags,
            text: (plain.textContent || '').replace(/\s+/g, ' ').trim()
          };
        });
        return entries;
      })
      .catch(function () {
        loading = null;
        throw new Error('search index unavailable');
      });

    return loading;
  };

  var makeSnippet = function (text, term) {
    var index = text.toLowerCase().indexOf(term);
    if (index < 0) return text.slice(0, 110);
    var start = Math.max(0, index - 40);
    var end = Math.min(text.length, index + term.length + 80);
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  };

  var render = function (query) {
    var q = query.trim().toLowerCase();
    if (!q) {
      hint('输入关键词开始搜索，支持标题、标签与正文。');
      return;
    }

    var terms = q.split(/\s+/).filter(Boolean);
    var matches = entries
      .map(function (entry) {
        var title = entry.title.toLowerCase();
        var tags = entry.tags.toLowerCase();
        var text = entry.text.toLowerCase();
        var haystack = title + ' ' + tags + ' ' + text;
        if (!terms.every(function (term) { return haystack.indexOf(term) >= 0; })) return null;

        var score = 0;
        terms.forEach(function (term) {
          if (title.indexOf(term) >= 0) score += 12;
          if (tags.indexOf(term) >= 0) score += 5;
          var at = text.indexOf(term);
          if (at >= 0) score += Math.max(1, 4 - Math.floor(at / 400));
        });
        return { entry: entry, score: score };
      })
      .filter(Boolean)
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, 8);

    results.innerHTML = '';
    if (!matches.length) {
      hint('没有找到与 “' + query.trim() + '” 相关的笔记。');
      return;
    }

    matches.forEach(function (match) {
      var entry = match.entry;
      var link = doc.createElement('a');
      link.className = 'search-result';
      link.href = entry.url;

      var title = doc.createElement('span');
      title.className = 'search-result-title';
      title.textContent = entry.title;

      var meta = doc.createElement('span');
      meta.className = 'search-result-meta';
      meta.textContent = entry.tags ? entry.tags : 'NOTE';

      var snippet = doc.createElement('span');
      snippet.className = 'search-result-snippet';
      snippet.textContent = makeSnippet(entry.text, terms[0]);

      link.appendChild(title);
      link.appendChild(meta);
      link.appendChild(snippet);
      results.appendChild(link);
    });
  };

  var debounceTimer = null;
  var onInput = function () {
    var query = input.value;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () { render(query); }, 90);
  };

  var openSearch = function () {
    lastFocused = doc.activeElement;
    overlay.hidden = false;
    doc.body.classList.add('no-scroll');
    input.value = '';
    hint('输入关键词开始搜索，支持标题、标签与正文。');
    setTimeout(function () { input.focus(); }, 20);

    loadIndex()
      .then(function () { if (input.value.trim()) render(input.value); })
      .catch(function () { hint('搜索索引尚未生成，请先运行 hexo generate。'); });
  };

  var closeSearch = function () {
    overlay.hidden = true;
    doc.body.classList.remove('no-scroll');
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  };

  openers.forEach(function (button) {
    button.addEventListener('click', openSearch);
  });

  closeTargets.forEach(function (button) {
    button.addEventListener('click', closeSearch);
  });

  overlay.addEventListener('click', function (event) {
    if (event.target === overlay) closeSearch();
  });

  input.addEventListener('input', onInput);

  doc.addEventListener('keydown', function (event) {
    var tag = (event.target.tagName || '').toLowerCase();
    var typing = tag === 'input' || tag === 'textarea' || event.target.isContentEditable;

    if (event.key === '/' && !typing && overlay.hidden) {
      event.preventDefault();
      openSearch();
    } else if (event.key === 'Escape' && !overlay.hidden) {
      closeSearch();
    }
  });
})();

(function () {
  'use strict';

  /* ---------- Live-region announcer ---------- */
  var liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');
  document.body.appendChild(liveRegion);

  function announce(msg) {
    liveRegion.textContent = '';
    requestAnimationFrame(function () { liveRegion.textContent = msg; });
  }

  /* ---------- Theme toggle ---------- */
  function syncThemeToggles() {
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    document.querySelectorAll('.theme-toggle').forEach(function (btn) {
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    });
  }

  document.addEventListener('click', function (e) {
    if (!e.target.closest('.theme-toggle')) return;
    var root = document.documentElement;
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (err) { }
    syncThemeToggles();
    document.dispatchEvent(new CustomEvent('themechange', { detail: { theme: next } }));
  });
  syncThemeToggles();

  /* ---------- Lightbox ---------- */
  var lastTrigger = null;
  var dialog = document.createElement('dialog');
  dialog.className = 'lightbox-dialog';
  dialog.setAttribute('aria-label', 'Expanded view');
  dialog.innerHTML =
    '<div class="lightbox-toolbar">' +
      '<a class="lightbox-open" target="_blank" rel="noopener noreferrer">Open original \u2197<span class="sr-only"> (opens in new tab)</span></a>' +
      '<button type="button" class="lightbox-close" aria-label="Close">&times;</button>' +
    '</div>' +
    '<figure class="lightbox-figure">' +
      '<img class="lightbox-img" alt="">' +
      '<div class="lightbox-svg-wrap" hidden></div>' +
      '<figcaption class="lightbox-caption"></figcaption>' +
    '</figure>';
  document.body.appendChild(dialog);

  var imgEl = dialog.querySelector('.lightbox-img');
  var svgWrap = dialog.querySelector('.lightbox-svg-wrap');
  var capEl = dialog.querySelector('.lightbox-caption');
  var openLink = dialog.querySelector('.lightbox-open');

  function closeLightbox() {
    if (dialog.open) dialog.close();
  }

  function openDialog(trigger) {
    lastTrigger = trigger || document.activeElement;
    dialog.showModal();
  }

  dialog.querySelector('.lightbox-close').addEventListener('click', closeLightbox);
  imgEl.addEventListener('click', closeLightbox);
  svgWrap.addEventListener('click', closeLightbox);
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) closeLightbox();
  });
  dialog.addEventListener('close', function () {
    svgWrap.innerHTML = '';
    imgEl.removeAttribute('src');
    if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus();
    lastTrigger = null;
  });

  function showImage(src, alt, trigger) {
    svgWrap.hidden = true;
    svgWrap.innerHTML = '';
    imgEl.hidden = false;
    imgEl.src = src;
    imgEl.alt = alt || '';
    imgEl.classList.toggle('lightbox-light-bg', /\.svg($|\?)/i.test(src) || /secret\.png($|\?)/i.test(src));
    openLink.hidden = false;
    openLink.href = src;
    capEl.textContent = alt || '';
    capEl.hidden = !alt;
    dialog.setAttribute('aria-label', alt ? 'Expanded image: ' + alt : 'Expanded view');
    openDialog(trigger);
  }

  function showSvg(svg, label, trigger) {
    var clone = svg.cloneNode(true);
    clone.style.maxWidth = 'none';
    clone.style.width = '100%';
    clone.style.height = 'auto';
    imgEl.hidden = true;
    openLink.hidden = true;
    capEl.hidden = true;
    svgWrap.innerHTML = '';
    svgWrap.appendChild(clone);
    svgWrap.hidden = false;
    dialog.setAttribute('aria-label', label ? 'Expanded diagram: ' + label : 'Expanded view');
    openDialog(trigger);
  }

  function imageIsLightboxable(img) {
    if (img.hasAttribute('data-no-lightbox')) return false;
    if (img.closest('.lightbox-dialog')) return false;
    var link = img.closest('a');
    if (link) {
      var src = img.currentSrc || img.src;
      var linkPath = new URL(link.href, location.href).pathname;
      var imgPath = new URL(src, location.href).pathname;
      if (linkPath !== imgPath) return false;
    }
    return true;
  }

  function activateImage(img) {
    var src = img.currentSrc || img.src;
    showImage(src, img.alt, img);
  }

  function activateDiagram(fig) {
    var svg = fig.querySelector('svg');
    if (svg) showSvg(svg, fig.getAttribute('aria-label'), fig);
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('.lightbox-dialog')) return;

    var fig = e.target.closest('.mermaid-diagram');
    if (fig && e.target.closest('svg')) {
      activateDiagram(fig);
      return;
    }

    var img = e.target.closest('.post-content img, .home img, .page-content img');
    if (!img || !imageIsLightboxable(img)) return;
    if (img.closest('a')) e.preventDefault();
    activateImage(img);
  });

  function onKeyActivate(handler) {
    return function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handler();
      }
    };
  }

  function enhanceLightboxTriggers() {
    document.querySelectorAll('.post-content img, .home img, .page-content img').forEach(function (img) {
      if (img.dataset.lbEnhanced || !imageIsLightboxable(img)) return;
      img.dataset.lbEnhanced = '1';
      var link = img.closest('a');
      if (link) return; // linked images keep native link keyboard behavior
      img.setAttribute('tabindex', '0');
      img.setAttribute('role', 'button');
      img.setAttribute('aria-haspopup', 'dialog');
      img.setAttribute('aria-label', 'Expand image: ' + (img.alt || 'image'));
      img.addEventListener('keydown', onKeyActivate(function () { activateImage(img); }));
    });
    document.querySelectorAll('.mermaid-diagram').forEach(function (fig) {
      if (!fig.querySelector('svg')) return;
      if (fig.dataset.lbEnhanced) {
        fig.setAttribute('aria-label', fig.getAttribute('data-diagram-title') || fig.getAttribute('aria-label') || 'Diagram');
        return;
      }
      fig.dataset.lbEnhanced = '1';
      fig.setAttribute('data-diagram-title', fig.getAttribute('aria-label') || 'Diagram');
      fig.setAttribute('tabindex', '0');
      fig.setAttribute('role', 'button');
      fig.setAttribute('aria-haspopup', 'dialog');
      fig.addEventListener('keydown', onKeyActivate(function () { activateDiagram(fig); }));
    });
  }

  document.addEventListener('mermaidrendered', enhanceLightboxTriggers);
  enhanceLightboxTriggers();

  /* ---------- Code copy buttons ---------- */
  function addCopyButtons() {
    document.querySelectorAll('div.highlight').forEach(function (block) {
      if (block.querySelector('.language-mermaid, code[class*="language-asciinema-"]')) return;
      if (block.closest('.language-mermaid, .mermaid-diagram') || block.parentElement.className.indexOf('language-mermaid') !== -1) return;
      if (block.querySelector('.code-copy-btn')) return;

      var pre = block.querySelector('pre');
      if (pre) {
        pre.setAttribute('tabindex', '0');
        pre.setAttribute('role', 'region');
        pre.setAttribute('aria-label', 'Code example');
      }

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy-btn';
      btn.textContent = 'Copy';
      btn.addEventListener('click', function () {
        var src = block.querySelector('code') || block.querySelector('pre');
        var text = src ? src.innerText : '';
        var done = function () {
          btn.textContent = 'Copied!';
          announce('Code copied to clipboard');
          setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
        } else {
          fallback(text, done);
        }
      });
      block.appendChild(btn);
    });
  }

  function fallback(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (err) { }
    document.body.removeChild(ta);
  }

  addCopyButtons();

  /* ---------- Animated WebP pause/play ---------- */
  function setupAnimatedMedia() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.querySelectorAll('img[src*="/assets/vid/"][src$=".webp"]').forEach(function (img) {
      if (img.closest('.animated-media-wrap')) return;
      var wrap = document.createElement('div');
      wrap.className = 'animated-media-wrap';
      img.parentNode.insertBefore(wrap, img);
      wrap.appendChild(img);

      var canvas = document.createElement('canvas');
      canvas.className = 'animated-media-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.hidden = true;
      wrap.appendChild(canvas);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'app-btn media-pause-btn';
      wrap.appendChild(btn);

      var paused = false;
      var frameReady = false;

      function drawFrame() {
        try {
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          frameReady = true;
        } catch (err) { frameReady = false; }
      }

      function apply(announceChange) {
        if (paused && !frameReady) drawFrame();
        if (paused && !frameReady) paused = false; // cannot freeze; keep playing
        img.hidden = paused;
        canvas.hidden = !paused;
        btn.textContent = paused ? 'Play animation' : 'Pause animation';
        btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
        if (announceChange) announce(paused ? 'Animation paused' : 'Animation playing');
      }

      btn.addEventListener('click', function () {
        paused = !paused;
        apply(true);
      });

      function init() {
        drawFrame();
        paused = !!reduce;
        apply(false);
      }

      if (img.complete && img.naturalWidth) init();
      else {
        btn.textContent = 'Pause animation';
        btn.setAttribute('aria-pressed', 'false');
        img.addEventListener('load', init, { once: true });
      }
    });
  }

  setupAnimatedMedia();
})();

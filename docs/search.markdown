---
layout: default
title: Search
permalink: /search/
description: "Search blog posts and web apps on System accidents."
robots: noindex, follow
sitemap: false
---

<section class="search-page" data-search-index="{{ '/search.json' | relative_url }}">
  <h1 class="post-title">Search</h1>

  <form role="search" id="search-form" class="search-form" action="{{ '/search/' | relative_url }}" method="get">
    <label for="search-input" class="app-label">Search posts and apps</label>
    <div class="search-input-row">
      <input id="search-input" class="app-input search-input" type="search" name="q" autocomplete="off" placeholder="Search titles, tags, or content...">
      <button type="submit" class="app-btn search-submit">Search</button>
    </div>
  </form>

  <noscript>
    <p>JavaScript is required for instant site search. You can browse all <a href="{{ '/blog/' | relative_url }}">blog posts</a> or <a href="{{ '/apps/' | relative_url }}">web apps</a> directly.</p>
  </noscript>

  <p id="search-status" class="search-status" role="status" aria-live="polite" aria-atomic="true"></p>
  <ol id="search-results" class="search-results"></ol>
</section>

<script src="{{ '/assets/js/search.js' | relative_url }}" defer></script>

---
layout: default
title: FunnIP
date: 2026-10-05 23:49:03 -0700
permalink: /apps/funnip/
description: "A tool that shows all possible notations of an IPv4 address (decimal, hex, octal)."
---

# FunnIP

Enter any valid IPv4 address notation (e.g., `127.0.0.1`, `0x7f000001`, `2130706433`) to see all its possible forms.

<div class="app-field" style="margin-top: 20px;">
    <label for="ip-input">IP Address</label>
    <input class="app-input" type="text" id="ip-input" placeholder="127.0.0.1" value="127.0.0.1" autocomplete="off" spellcheck="false" aria-describedby="error-message" style="width: 100%; max-width: 400px;">
</div>

<div class="app-checkbox-row">
    <label>
        <input type="checkbox" id="leading-zeros">
        Include unnecessary leading zeros
    </label>
</div>

<div class="app-field">
    <label>
        <input type="checkbox" id="show-links">
        Format as hyperlinks
    </label>
    <div class="app-note">
        <em>Note: Link previews might show the standard IPv4 notation instead of the generated notation.</em>
    </div>
</div>

<div class="app-header-row">
    <h2 class="app-subheading">Generated Notations (<span id="count-badge">0</span>)</h2>
    <button id="copy-btn" type="button" class="app-btn">Copy All</button>
</div>

<div id="error-message" class="app-error" role="alert">
    Invalid IP address format. Please enter a valid notation.
</div>

<div id="results-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>

<pre id="results-output" class="app-output"></pre>

<script src="{{ '/assets/js/funnip.js' | relative_url }}"></script>

---

<br>
<small>Credit to the original author: <a href="https://lucb1e.com/randomprojects/php/funnip.php" target="_blank" rel="noopener noreferrer">lucb1e</a></small>

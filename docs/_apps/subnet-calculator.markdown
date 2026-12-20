---
layout: default
permalink: /apps/subnet-calculator/
date: 2026-10-06 16:02:54 -0700
description: "A visual IPv4 subnet calculator to divide and join subnets dynamically."
title: Subnet Calculator
---

# Visual Subnet Calculator

A tool to help you divide and join IPv4 subnets dynamically. 

<div class="app-panel">
    <form id="subnet-form" novalidate>
        <div class="app-controls">
            <div>
                <label for="network-input" class="app-label">Network Address</label>
                <input class="app-input" type="text" id="network-input" value="10.0.0.0" style="width: 150px;">
            </div>
            <div>
                <label for="mask-input" class="app-label">Mask (/)</label>
                <input class="app-input" type="number" id="mask-input" value="16" min="0" max="32" style="width: 80px;">
            </div>
            <div>
                <button id="update-btn" type="submit" class="app-btn" style="padding: 9px 15px;">Update</button>
            </div>
        </div>
    </form>
    <div id="subnet-error" class="app-note" role="alert" style="color: var(--error-text); margin-top: 10px; display: none;">Invalid network or mask.</div>
    <div id="subnet-warning" class="app-note" role="status" aria-live="polite" style="font-style: italic; margin-top: 10px; display: none;"></div>
    <fieldset class="app-fieldset">
        <legend>Visible columns</legend>
        <label><input type="checkbox" id="col-subnet" checked> Subnet</label>
        <label><input type="checkbox" id="col-netmask"> Netmask</label>
        <label><input type="checkbox" id="col-range" checked> Range</label>
        <label><input type="checkbox" id="col-useable" checked> Useable</label>
        <label><input type="checkbox" id="col-hosts" checked> Hosts</label>
        <label><input type="checkbox" id="col-divide" checked> Divide</label>
        <label><input type="checkbox" id="col-join" checked> Join</label>
    </fieldset>
</div>

<div id="subnet-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>

<div class="breakout">
    <table id="subnet-table">
        <caption class="sr-only">IPv4 subnet calculator table</caption>
        <thead>
            <tr style="border-bottom: 2px solid var(--border);">
                <th scope="col" id="th-subnet">Subnet</th>
                <th scope="col" id="th-netmask">Netmask</th>
                <th scope="col" id="th-range">Range</th>
                <th scope="col" id="th-useable">Useable</th>
                <th scope="col" id="th-hosts">Hosts</th>
                <th scope="col" id="th-divide" title="Use the buttons below to split and join subnets.">Divide</th>
                <th scope="col" id="join-header" style="text-align: center;" title="Use the buttons below to split and join subnets.">Join</th>
            </tr>
        </thead>
        <tbody id="subnet-tbody">
            <!-- Rows injected here by JavaScript -->
        </tbody>
    </table>
</div>

<script src="{{ '/assets/js/subnet-calculator.js' | relative_url }}"></script>

---

<small>Credit to the original author: <a href="https://www.davidc.net/sites/default/subnets/subnets.html" target="_blank" rel="noopener noreferrer">davidc.net</a></small>

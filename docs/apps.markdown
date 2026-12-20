---
layout: apps
title: Web Apps
permalink: /apps/
description: "Browser-based networking and developer utilities, including FunnIP and a visual IPv4 subnet calculator."
---

{% if site.apps.size > 0 or site.data.external_apps.size > 0 %}
<ul>
  {% for app in site.apps %}
  <li>
    <a href="{{ app.url | relative_url }}">{{ app.title }}</a> - {{ app.description }}
  </li>
  {% endfor %}
  {% for app in site.data.external_apps %}
  <li>
    <a href="{{ app.url }}" rel="noopener noreferrer">{{ app.title | escape }}</a> - {{ app.description }}
  </li>
  {% endfor %}
</ul>
{% else %}
<p>No apps found.</p>
{% endif %}

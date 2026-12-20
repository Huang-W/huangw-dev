#!/bin/bash

# Generates a markdown table of contents from headings on stdin.
# Anchors mimic Kramdown heading ids: punctuation is stripped, spaces become hyphens.
grep -E "^#{1,5} " | sed -E 's/(#+) (.+)/\1:\2:\2/g' | awk -F ":" '{ gsub(/#/,"  ",$1); gsub(/[^A-Za-z0-9 -]/,"",$3); gsub(/[ ]/,"-",$3); print $1 "- [" $2 "](#" tolower($3) ")" }'

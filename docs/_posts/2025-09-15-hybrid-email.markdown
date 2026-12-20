---
layout: post
title:  "Hybrid (cloud) email"
date:   2025-09-08 13:00:00 -0700
tags: [ses, s3, sns, http, porkbun, cloudflare, aws, dovecot, mailcow]
description: "Cheap option for unlimited custom domain emails (for those that don't value their time)."
redirect_from:
  - /ses/s3/sns/http/porkbun/cloudflare/aws/dovecot/mailcow/2025/09/08/hybrid-email.html
---

## Requirements

1. Your own public domain with ability to change the authoratative nameservers for your domain. Choose a domain registrar that support changing authoritative nameservers, such as Porkbun, GoDaddy, Namecheap, Google Domains, etc. Avoid domain registrars that don't support changing authoritative nameservers, such as Cloudflare and Wix: they are cheaper than other options, but locking the authoritative nameservers to them creates vendor lock-in to their platform and services, and it means they can take down your site without any recourse for you. Avoid domain resellers like Shopify, Wordpress, etc... as well for similar reasons.
2. An AWS account with the `us-east-1` region enabled for SES (Simple Email Service) support.
3. Access keys for the AWS account with the following permissions:
```
```
4. A cloudflare account with an API key.
5. [Terraform](https://developer.hashicorp.com/terraform/install) installed locally.
6. Git client installed locally with access to [github](https://github.com/).

## DNS configuration



## Smtp server

Initially, I chose to use [Amazon SES](https://docs.aws.amazon.com/ses/latest/dg/Welcome.html) as an SMTP server over a fully self-hosted option for a few reasons:
1. Leverage the reputation of IP pools owned by SES for sending emails
2. Less downtime than with self-hosted option (misconfigured, power outage, etc.)

From what I've heard, IP is one of the biggest factor in email rejection, and can cause a rejection even if SPF, DKIM, and DMARC are configured properly with strict policies and even if you have an old sending domain. For example, [spamhaus](https://www.spamhaus.org/) has an ASN drop list, and there is some contention about whether inclusion in this even legal: see [spamhaus conflicts on wikipedia](https://en.wikipedia.org/wiki/The_Spamhaus_Project#Conflicts) for more info. At my old employer, RingCentral, we had to get our IPs removed from Spamhaus's blacklist a few times.

In practice though, the age of my domain still impacts my reputation, and I've gotten reports that my emails still hit the spam filter.

## Design overview

[![Hybrid email architecture diagram: a domain registered at Porkbun uses Cloudflare DNS; AWS SES in us-east-1 receives mail into S3, SNS sends a webhook to a Dovecot VM at home that serves IMAP to an email client, and outgoing mail is sent through SES over SMTP](/assets/img/SES-Home-Hybrid-v2.webp)](/assets/img/SES-Home-Hybrid-v2.webp)

The final flow is :
1. Send emails using SES
2. Store emails in S3
3. Send webhooks to residential IP when new object in S3 is created
4. Pull email from S3 when webhook is received
5. Move emails to appropriate folder for dovecot to process
6. Configure your email client to use dovecot as IMAP server and SES as SMTP server

I ended up creating a subdomain for email sending, since SES email receiving didn't support wildcards.

![Terraform aws_ses_receipt_rule listing many per-company recipient addresses at huangw.dev, with the applications.huangw.dev entry highlighted in red](/assets/img/2025-09-08_17-09.png)

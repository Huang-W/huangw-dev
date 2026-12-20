---
layout: post
title:  "Always-on dashcam"
date:   2026-09-09 13:00:00 -0700
tags: [blackvue, cloud, gl.inet, fi, google, car, dashcam, simcard]
description: "Always on dashcam for your gas guzzler (as long as your battery doesn't die)"
---

Currently, my mode of transportation is my brother's Mazda CX-5 Touring edition (2018). It was already a nice car to begin with, even as it missed a few features from this decade. As is tradition, I ended up playing with the car a bit.

My first modification was to install a subwoofer under the passenger seat. Initially, I was a bit worried about draining the battery, but in this car, the cigarette lighter provides no power while the car is off, so I was able to use the lighter's fuse as a remote turn-on wire for the subwoofer: this way the subwoofer never uses power while the car is off. The hardest part here was to figure out which wires were signal wires without tearing the car apart... and then to find the male/female adapter for sale online using pictures alone (anyone want some spare Toyota 24-pin adapters?).

My next project was to get Android Auto on this bad boy. This one I really did have to tear the car apart. The head unit physically supported android auto: it just needed [new firmware](https://www.youtube.com/watch?v=Gxlo-acSCRg) and a USB hub which a dedicated data cable for the android auto connection.

My latest project was to make sure my car was being monitored while it sat in the parking structure every day.

I had a few goals in mind:
1. The dashcam should be able to record events while I'm away from the car.
2. I should be able to access these events without physically interacting with the device.
3. The events should be preserved even if the dashcam is destroyed.

The goals I had limited the types of equipments I could use, and made a few others necessary as well:
1. External battery to protect car battery from accidentally being drained.
2. Dashcams which could utilize data sim card, or had wifi connectivity.
3. Wifi travel routers which supported using data sim card if dashcam didn't.
4. Cell phone plan which gives you unlimited data and free data sim cards.

[![Wiring diagram of the always-on dashcam: a fuse tap on the car fuse block feeds an external battery that powers the front and rear cameras and a Wi-Fi travel router with a Google Fi data SIM, which uploads recordings to cloud storage while a phone controls the devices over Bluetooth](/assets/img/car-dashcam.webp)](/assets/img/car-dashcam.webp)

The front dash cam provides power to and receives data from the rear camera. The dashcam receives power from an external battery. The battery is tapped into the fuse for the front cigarette lighter, so that it charges only when the car is on. The travel router has an internal battery and connects to Google Fi via cellular signal. The dash cam connects to the travel router's wifi network. All devices are controlled locally using bluetooth. Video recording events from the dashcam are uploaded to the cloud.

All devices support charging at **12V**. The external battery has a capacity of **7.5Ah** and charges at a rate of **9A** when the car is on (about 50 minutes driving from 0 to 100%).

The dashcam I'm using consumes electricy at a rate of about **500mA** while recording.


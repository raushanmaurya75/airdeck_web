# AirDeck live casting (web host + Android TV receiver)

Host (React, repo `airdeck_web`): Console -> **Create Live Room** -> 6-character room code.
Receiver (Flutter, this repo): enter the code on the TV -> joins directly (or waits if the host turned on **Approve each TV**).

## How it works
- Signaling (join, approval, WebRTC offer/answer/ICE) uses free public MQTT-over-WebSocket brokers
  (`broker.emqx.io`, `broker.hivemq.com`), topics `airdeck/v1/<CODE>/...`. No account or key needed.
  Replace `Signaling.brokers` (app) and `BROKERS` in `src/lib/signaling.js` (web) with your own server later.
- Everything else is WebRTC, device to device: `ctl` data channel (live events), `bulk` data channel
  (slide images, sent once), and one video + one audio track (live video / screen share).
- Presentations: open a PDF (PowerPoint: File > Export > PDF) or images. Pages go to every TV once; page, scroll, pointer, zoom are live events.
- Video: host plays a file in the browser; it is captured and streamed live (pause/seek mirror). Use Chrome/Edge on desktop and keep the tab in front.

## Limits (free setup)
- Mesh: the host uploads one stream per TV (~2.5 Mbps at 720p, ~4.5 Mbps at 1080p). Max TVs = host upload / bitrate.
  Slides and PDF scale much further (tiny events). For big rooms move to an SFU server later.
- TURN relay (Metered, free plan) is a last resort only: the first attempt gathers host/srflx candidates alone, so devices on the same Wi-Fi connect directly and relay nothing. The relay is added only on a retry after a direct connection fails (strict or guest Wi-Fi with client isolation).
- Public brokers are shared and unauthenticated: use approval mode for sensitive rooms.
- PowerPoint animations are not played; use Screen share mode for that.

# Raid[in]

A small hobby project that builds a Mythic raiding & Mythic+ CV for World of Warcraft characters using the [Warcraft Logs API v2](https://www.warcraftlogs.com/api/docs) and [Raider.IO](https://raider.io/api). Plain JavaScript, zero dependencies.

> **Note:** This is a passion project put together over two evenings for fun. It is a pure hobby project and is not actively maintained.

## What it does

- Combines one or more characters into a single raiding & M+ resume
- Pulls Mythic progress, Cutting Edge dates, guild history, World Ranks / Hall of Fame, parses, and M+ scores
- Exports to standalone HTML, Wrapped GIF, Discord, Markdown, PDF/Print, or a shareable link

## Run locally

Requires **Node.js 22.9+**.

1. Create a Warcraft Logs API client at <https://www.warcraftlogs.com/api/clients> (any redirect URL, leave **Public Client** unchecked).
2. Copy `.env.example` to `.env` and fill in `WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`.
3. Start the app:

```bash
npm start   # http://localhost:3000
npm test    # run tests
```

*(You can also run it without server credentials and enter a key directly in the UI via **WCL Key**.)*

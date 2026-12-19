# Contributing

Bug reports and pull requests are welcome. A small repro is the most useful thing you can send.

## Before you write code

- **A bug:** open an issue, or go straight to a pull request if the fix is small.
- **A new API or a change in how something looks:** open an issue first. We may say no, and it is better to hear that early.

## Set up

You need Node 24 and pnpm 10. `.nvmrc` and `packageManager` hold the versions.

```sh
git clone https://github.com/threegpu/fiber.git
cd fiber
pnpm install
pnpm --filter fiber-example exec expo start --web
```

The folders under `vendor/` are git submodules, for reference only. You do not need them.

## Check your change

Run what covers the files you touched:

| You changed | Run |
| --- | --- |
| `packages/fiber` | `pnpm --filter @threegpu/fiber check` and `pnpm --filter @threegpu/fiber test` |
| `packages/d3` | `pnpm --filter @threegpu/d3 check` and `pnpm --filter @threegpu/d3 test` |
| Exports, dependencies, types or the Vite plugin | `node scripts/consumer-web.mjs` (needs Chrome) |

CI runs all of them on your pull request.

## Pull requests

- One fix or feature per pull request, small enough to read in a few minutes.
- A bug fix comes with a test that fails without it.
- Say what was wrong, what you changed, and how you checked it. A screenshot helps when pixels change.
- The renderer is WebGPU only. Please do not add WebGL fallbacks.
- Code written with an AI tool is fine. You are responsible for it: run it, and be ready to explain it.

Your contribution is released under the [MIT License](LICENSE). What you can expect from us is in [SUPPORT.md](SUPPORT.md).

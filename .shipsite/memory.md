# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-27 · 仅对共用页头及其样式做本次小范围修复：桌面只保留右侧账号入口，窄屏在展开菜单内保留同一入口；白色资料底板配正文色；保留免费转换、打印和下载等既有功能，不改部署、后台配置和品牌语言路径。 — owner's words: "仅调整共用页头和对应样式。桌面只保留右侧账号入口，窄屏在展开菜单内保留同一入口。白色资料底板搭配正文色…保留现有免费转换、打印及下载。" — examples, not rules: 白色资料底板搭配正文色; 免费转换、打印及下载 — why: 操作者明确限定本轮只改页头以消除重复登录入口并改善手机导航对比度，其余一切保持原样。 (from owner)
- 2026-12-27 · 本站仅调整共用页头及其对应样式：桌面只保留右侧账号入口，窄屏账号入口放进展开菜单，白色资料底板搭配正文色，保留原有免费转换、打印与下载等全部功能。 — owner's words: "仅调整共用页头和对应样式。桌面只保留右侧账号入口，窄屏在展开菜单内保留同一入口。白色资料底板搭配正文色，保留原导航、品牌和登录逻辑。" — examples, not rules: 保留现有免费转换、打印及下载 — why: 操作员要求只做页头小范围修复，不动其余功能与配置。 (from owner)

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
- 2026-12-26 · Quality ruler blockers after passing build (run 6): (1) every route "rendered-layout": two visible header links on one row share label+destination — SiteChrome header renders brand link (label = brandName, href /) AND a  — why: check-25 keys: /:rendered-layout, /contact+cookies+pricing+privacy+refund+terms:rendered-layout, /pricing:text-squeezed, /privacy+terms+refund:markdown-link-leak, link-in-text-block (#f6d79a vs #f3f5f1, example a[href=/refund/]). (from run_e0aeaa23-098)
- 2026-12-26 · render_draft is blocked on this site: every attempt returns owner_browser_unavailable:cloud_browser_held — the owner's Cloudflare browser hours are used, so no home-screen render can run in design. — why: Six attempts across two runs all returned the same refusal; the tool's own message says to carry on with check_design and look_at_reference, and self_check_draft (static source check) passes clear, so the design stage completes without a visual render. (from run_826970d4-272-design)

## Lessons
_(none yet)_

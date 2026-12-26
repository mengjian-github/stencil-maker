# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
_(none yet)_

## Never do
_(none yet)_

## Product decisions
_(none yet)_

## Open issues
- 2026-12-26 · Quality ruler blockers after passing build (run 6): (1) every route "rendered-layout": two visible header links on one row share label+destination — SiteChrome header renders brand link (label = brandName, href /) AND a  — why: check-25 keys: /:rendered-layout, /contact+cookies+pricing+privacy+refund+terms:rendered-layout, /pricing:text-squeezed, /privacy+terms+refund:markdown-link-leak, link-in-text-block (#f6d79a vs #f3f5f1, example a[href=/refund/]). (from run_e0aeaa23-098)
- 2026-12-26 · render_draft is blocked on this site: every attempt returns owner_browser_unavailable:cloud_browser_held — the owner's Cloudflare browser hours are used, so no home-screen render can run in design. — why: Six attempts across two runs all returned the same refusal; the tool's own message says to carry on with check_design and look_at_reference, and self_check_draft (static source check) passes clear, so the design stage completes without a visual render. (from run_826970d4-272-design)

## Lessons
_(none yet)_

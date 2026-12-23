# PARAKH scoped SEO crawler

Use the `seo.crawl` command on a paired local runner target that explicitly allows the command. Queue it from an approved local assessment draft. It runs in the separate assessment worker. No external API or browser is required.

The crawler uses GET for approved HTML, robots.txt, and sitemap.xml, and HEAD for uncrawled internal links (GET only if HEAD is unsupported). Each request resolves and pins the approved target address. Every redirect is rechecked against the same scheme, host, port, path prefixes, excluded paths, network class, and robots policy. External links are listed but never requested. It does not submit forms, follow queries, or read credentials.

`maxPages` counts HTML pages, `maxDepth` bounds traversal from the start URL, and `maxRequests` counts all requests, including robots, sitemap, redirects, and link checks. The target policy caps these by environment. Each response is limited to 1 MB; the raw JSON artifact is limited to 2 MB. The report records coverage and truncation. If `/robots.txt` is approved but unavailable, the crawl stops. If the root robots or sitemap paths are outside the approved target path, they are not fetched, and their status is recorded as out-of-scope. Sitemap indexes are reported but not recursively expanded.

The report includes status, redirects, title, description, headings, canonical, robots meta and X-Robots-Tag, sitemap locations, links and checked internal link status, images and ALT, hreflang, OpenGraph, Twitter, viewport, language, JSON-LD validity/types, Microdata and RDFa counts. The JSON report is stored as a confidential artifact linked to deterministic Evidence and Findings. External URLs are not checked for breakage.

PARAKH v1 technical and on-page percentages count one point per applicable check and exclude unknown checks. Technical checks cover HTTP 200, noindex, self canonical, robots allowance, sitemap conflicts when an inspected page is listed, and checked internal link status. On-page checks cover title, description, H1, missing ALT attributes, viewport, language, OpenGraph, Twitter card, present JSON-LD validity, and title/description duplication across inspected pages. The score represents only this bounded crawl; it is not a search ranking prediction. Structured data presence is not required, and Microdata/RDFa are inventoried rather than scored. Robots restrictions are crawl rules, not a guarantee that a URL cannot be indexed.

From the workspace root:

```powershell
npm install
npm run typecheck --prefix services/local-runner
npm test --prefix services/local-runner
npm run typecheck --prefix apps/api
npm run build --prefix apps/web
```

A controlled local HTTP target is exercised by `services/local-runner/test/seo-crawler.test.ts`. It checks parser fields, robots and sitemap handling, redirects, duplicate metadata, conflicts, broken internal links, request budgets, and denial of off-scope/external fetches.

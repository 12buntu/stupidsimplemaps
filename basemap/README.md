# Basemap regions

The Protomaps planet builds don't allow browser (CORS) reads, so the app reads basemap
extracts from our own Cloudflare R2 bucket. `.github/workflows/basemap.yml` refreshes them
monthly from the newest planet build:

1. reads `regions.json` (edit it to add or change areas; keep the total under R2's 10 GB free tier),
2. runs `pmtiles extract` for each region,
3. uploads `<id>-<build>.pmtiles` and an index `regions.json` (with each region's public URL) to the bucket,
4. deletes that region's older extracts, keeping the previous one so in-progress downloads finish.

Sizes at z15 from the 2026-12-19 build: nc-va 1.8 GB, California 1.5 GB, US West 4.9 GB.

## One-time setup

1. Cloudflare dashboard › R2 › **Create bucket** (e.g. `ssm-basemaps`).
2. Bucket › Settings › **Public access**: enable the r2.dev URL (or connect a custom domain). Note the URL.
3. Bucket › Settings › **CORS policy**, paste:
   ```json
   [{"AllowedOrigins":["https://12buntu.github.io","http://localhost:8080"],
     "AllowedMethods":["GET","HEAD"],
     "AllowedHeaders":["range","if-match"],
     "ExposeHeaders":["etag","content-length","content-range"],
     "MaxAgeSeconds":3000}]
   ```
4. R2 › **Manage API tokens** › create a token with *Object Read & Write* on that bucket.
5. GitHub repo › Settings › Secrets and variables › Actions:
   - Secrets: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
   - Variables: `R2_BUCKET` (bucket name), `R2_PUBLIC_URL` (e.g. `https://pub-xxxx.r2.dev`, no trailing slash),
     and `BASEMAP_URL` = `<R2_PUBLIC_URL>/regions.json` (baked into the app as its default basemap source).
6. Actions › **Refresh basemap extracts** › Run workflow. Then re-run the Pages deploy (or push) so the app picks up `BASEMAP_URL`.

# Legacy MongoDB code (kept for reference only)

The app now runs on PostgreSQL (Prisma). This folder keeps the old Mongoose models and
the one-time MongoDB scripts so nothing is lost. They are **not** used by the server.

- `models/` – the original Mongoose schemas (the Postgres schema in `prisma/schema.prisma` mirrors them)
- `importAdsLeads.js`, `importFBAdsScarlet.js` – one-time ad lead imports (already in the data)
- `removeDuplicateLeads.js` – one-time cleanup; Postgres now enforces unique phone numbers

They need `MONGODB_URI` and the `mongoose` package. Delete this folder once MongoDB is retired.

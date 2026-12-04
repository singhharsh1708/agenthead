# Deploying

The API runs as a single container behind the dashboard's reverse proxy.

- Build with `npm run build`; the image copies `dist/` and `data/`.
- `PORT` sets the listening port (default 8080).
- Health checks hit `/healthz`, which returns 200 once the data is loaded.

Releases are tagged `vX.Y.Z` and deployed by the release workflow. Roll back by
redeploying the previous tag; the API holds no state of its own.

# empireelectricnv.com (public website)

Copy of the live public site, kept here so there is one place to find it.
It deploys to the `empire-website` Vercel project (not auto-deployed from this repo).

- `index.html` is the whole site.
- Logos, icons and the social share image load from the hub at
  `https://www.empireelectricnv.app/brand/`, so a logo change in `public/brand/` updates both sites.
- `vercel.json` redirects the old `/assets/*` logo and icon paths to those same files.
- Team photos (`assets/team/*.jpg`, `owners.webp`) live only in the Vercel deployment.

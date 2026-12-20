# Deployment and environment variables

## Environment Variables

### Backend (`backend/.env`)

Use this template during local development:

```
DATABASE_URL=postgresql+psycopg2://postgres.<project-ref>:<URL_ENCODED_PASSWORD>@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
SECRET_KEY=your-32-char-secret-key
ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=480
CORS_ORIGINS=http://localhost:5173
FRONTEND_URL=
PASSWORD_RESET_EXPIRE_MINUTES=30
UPLOAD_DIR=uploads
AUTH_COOKIE_SECURE=false
AUTH_COOKIE_SAMESITE=lax

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
PROXY_SHARED_SECRET=
```

For Supabase passwords, URL-encode special characters before adding them to
`DATABASE_URL`:

```
@ -> %40
# -> %23
/ -> %2F
: -> %3A
& -> %26
+ -> %2B
% -> %25
```

The backend reads `DATABASE_URL` from the environment, normalizes
`postgresql://` URLs to `postgresql+psycopg2://`, and adds `sslmode=require`
for remote Postgres hosts.

### Frontend (`frontend/.env`)

For local development, set the backend API URL in `frontend/.env`:

```
VITE_API_URL=http://localhost:8000
```

`VITE_API_URL` is the API base URL used by the frontend. For production, set it
to the deployed backend URL; the Vercel configuration is covered below.

## Deployment

### Database: Supabase

1. Create a Supabase project.
2. Open Project Settings -> Database -> Connection string.
3. Use the pooler URL on port `6543`.
4. URL-encode the database password before adding it to `DATABASE_URL`.

### Backend: Hugging Face Spaces

Create a Docker Space using the repository root. The root `Dockerfile` runs the
FastAPI backend with:

```
uvicorn app.main:app --host 0.0.0.0 --port 7860
```

Set these Hugging Face Space secrets or variables:

```
DATABASE_URL=postgresql+psycopg2://postgres.<project-ref>:<URL_ENCODED_PASSWORD>@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
SECRET_KEY=your-32-char-secret-key
ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=480
UPLOAD_DIR=/data/uploads
CORS_ORIGINS=http://localhost:5173
FRONTEND_URL=http://localhost:5173
PASSWORD_RESET_EXPIRE_MINUTES=30
AUTH_COOKIE_SECURE=true
AUTH_COOKIE_SAMESITE=none
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
PROXY_SHARED_SECRET=your-32-char-proxy-shared-secret
```

`UPLOAD_DIR=/data/uploads` is supported by the Docker image. The image creates
`/data/uploads` and gives the Hugging Face user ownership before the app starts.

### Frontend: Vercel

1. Connect GitHub repo.
2. Set the root directory to `frontend`.
3. Add these environment variables:

```
VITE_API_URL=https://hfusername-gateprep.hf.space
API_PROXY_TARGET=https://hfusername-gateprep.hf.space
PROXY_SHARED_SECRET=your-32-char-proxy-shared-secret
```

Set `PROXY_SHARED_SECRET` to the **same value** on both Hugging Face Spaces and
Vercel so `frontend/api/proxy.js` can forward the verified client IP
(`X-Client-IP`) without all proxied users sharing Vercel's egress IP bucket. At
least 32 characters is recommended. When rotating the secret, update one side
and then the other promptly: while the two sides differ there is a brief
fallback to the shared egress bucket, and mismatches appear in the HF logs as an
`"Ignoring X-Client-IP"` warning.

For production CORS, set this in the Hugging Face backend environment:

```
CORS_ORIGINS=http://localhost:5173
AUTH_COOKIE_SECURE=true
AUTH_COOKIE_SAMESITE=none
```

Use `AUTH_COOKIE_SAMESITE=strict` only when the frontend and backend are served
from the same site, such as behind one HTTPS reverse proxy. Cross-site frontend
and API deployments need `SameSite=None; Secure` or the browser will log in
successfully but omit the cookie on the next API request.

Render wake-up cron instructions are obsolete for the Hugging Face Spaces
backend.

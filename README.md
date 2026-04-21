# ESSL Biometric Server

Node.js server for biometric data ingestion from Electron JS devices via GCP Pub/Sub.

## Architecture

```
Electron JS App
    │
    ├── POST /api/auth/login ──────────────► Node.js Server ──► PostgreSQL
    │         (JWT token)                         │
    │                                             │
    ├── Publish ──► GCP Pub/Sub ──────────────────┤
    │           (biometric-ingest topic)          │ subscribe
    │                                             ▼
    │                                     Save to DB (PostgreSQL)
    │                                             │
    └── Subscribe ◄── GCP Pub/Sub ◄──────── Publish ACK
                   (biometric-ack topic)
```

## Flow

1. Electron app calls `POST /api/auth/login` → receives `JWT token`
2. Electron publishes biometric payload to `biometric-ingest` Pub/Sub topic (with JWT in attributes)
3. Server subscriber receives message → validates → saves to PostgreSQL
4. Server publishes ACK to `biometric-ack` Pub/Sub topic
5. Electron subscriber receives ACK → confirms save

## Pub/Sub Message Format

### Biometric Ingest (Electron → Server)
```json
{
  "userId": "uuid",
  "deviceId": "DEVICE-001",
  "biometricType": "FINGERPRINT",
  "templateData": { "features": [...], "quality": 85 },
  "capturedAt": "2024-01-01T10:00:00.000Z",
  "rawPayload": {}
}
```

### ACK Response (Server → Electron)
```json
{
  "recordId": "uuid",
  "userId": "uuid",
  "deviceId": "DEVICE-001",
  "biometricType": "FINGERPRINT",
  "status": "SAVED",
  "isDuplicate": false,
  "error": null,
  "ackedAt": "2024-01-01T10:00:01.000Z"
}
```

## Setup

### 1. Prerequisites
- Docker & Docker Compose
- GCP project with Pub/Sub API enabled
- GCP Service Account with `roles/pubsub.editor` role

### 2. GCP Service Account
```bash
# Create service account
gcloud iam service-accounts create essl-biometric \
  --display-name="ESSL Biometric Server"

# Grant Pub/Sub permissions
gcloud projects add-iam-policy-binding YOUR_PROJECT_ID \
  --member="serviceAccount:essl-biometric@YOUR_PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/pubsub.editor"

# Download key file
gcloud iam service-accounts keys create secrets/gcp-service-account.json \
  --iam-account=essl-biometric@YOUR_PROJECT_ID.iam.gserviceaccount.com
```

### 3. Environment Variables
```bash
cp .env.example .env
# Fill in GCP_PROJECT_ID, JWT_SECRET, JWT_REFRESH_SECRET, and DB credentials
```

### 4. Run with Docker
```bash
# Create secrets directory
mkdir -p secrets

# Place GCP service account JSON at secrets/gcp-service-account.json

# Start all services (DB + migrate + server)
docker-compose up -d

# View logs
docker-compose logs -f server

# Stop
docker-compose down
```

### 5. Run Locally (Dev)
```bash
npm install
npx prisma generate
npx prisma migrate dev --name init
node prisma/seed.js
npm run dev
```

## API Reference

### Auth
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/login` | Login, returns JWT + refresh token |
| POST | `/api/auth/refresh` | Refresh access token |
| GET | `/api/auth/me` | Get current user |

### Biometric
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/biometric/health` | Service health check |
| GET | `/api/biometric/records` | List biometric records (paginated) |

### Health
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Server health check |

## Default Credentials (Seed)
- **Admin:** `admin@essl.com` / `Admin@123`
- **Device User:** `device@essl.com` / `Device@123`
- **Device ID:** `DEVICE-001`

---

## Edge Case Handling Plan

### 1. Duplicate Biometric Data
- **Detection:** SHA-256 hash of `templateData` compared per `userId + biometricType`
- **Handling:** Record marked as `DUPLICATE`, ACK still sent with `isDuplicate: true`
- **Why:** Prevents double-saves from network retries or Pub/Sub redelivery

### 2. Pub/Sub Message Redelivery (At-Least-Once Delivery)
- **Risk:** Server processes same message twice if ACK not sent before deadline
- **Handling:** Idempotency via `templateHash` deduplication in DB before insert
- **Config:** `ackDeadlineSeconds: 60` — server must process within 60s or message is redelivered

### 3. Invalid / Malformed Payload
- **Detection:** Required field validation (`userId`, `deviceId`, `biometricType`, `templateData`)
- **Handling:** Message is ACKed immediately (no nack to avoid retry loop), ACK published with `status: FAILED`
- **Why:** Retrying malformed data is pointless and wastes resources

### 4. Device Not Registered / Inactive
- **Detection:** `Device` lookup by `deviceId` before save
- **Handling:** Message ACKed, ACK published with `status: FAILED` and error message
- **Electron side:** Should re-register device via login with `deviceId` in body

### 5. Database Unavailable
- **Detection:** Prisma throws connection error during save
- **Handling:** Message NACKed — Pub/Sub will redeliver after backoff (10s–600s)
- **Config:** `retryPolicy` with min/max backoff on subscription
- **Alert:** Error logged for monitoring/alerting

### 6. GCP Pub/Sub ACK Topic Unavailable
- **Handling:** ACK publish failure is logged as error, does NOT affect DB save
- **Electron side:** Must implement timeout — if no ACK in N seconds, query `/api/biometric/records` as fallback

### 7. JWT Token Expiry on Device
- **Handling:** Device uses `POST /api/auth/refresh` with refresh token (7d TTL)
- **Fallback:** If refresh token also expired, device re-calls login
- **Note:** JWT is used for REST API; Pub/Sub messages are authorized via GCP IAM on the topic

### 8. Biometric Template Data Too Large
- **Handling:** Express body limit is `1mb`; for Pub/Sub, GCP enforces 10MB message limit
- **Best practice:** Store raw template in GCS bucket, send only hash/metadata in Pub/Sub message

### 9. Pub/Sub Subscriber Crash / Server Restart
- **Handling:** Unprocessed messages remain in subscription (not yet ACKed)
- **On restart:** Subscriber re-attaches and processes pending messages
- **Docker:** `restart: unless-stopped` ensures auto-recovery

### 10. Concurrent Message Processing Overload
- **Handling:** `flowControl.maxMessages: 10` limits concurrent in-flight messages
- **Scale:** Run multiple server replicas — each gets a share of subscription messages

### 11. Dead Letter Queue (DLQ)
- **Config:** After 5 failed delivery attempts, message moved to `biometric-ingest-dead-letter` topic
- **Action Required:** Monitor DLQ topic and alert ops team for manual inspection

### 12. Clock Skew on Electron Device
- **Risk:** `capturedAt` timestamp may be wrong if device clock is off
- **Handling:** Server records `processedAt` (server time) separately from `capturedAt` (device time)
- **Validation:** Reject `capturedAt` values more than 24h in the future or 7 days in the past (recommended)

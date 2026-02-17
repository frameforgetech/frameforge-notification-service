# FrameForge Notification Service

Email and notification service for FrameForge system.

## 🚀 Features

- **Email Notifications** - Send job status emails via SMTP
- **RabbitMQ Consumer** - Listen for notification events
- **Retry Logic** - Automatic retry for failed notifications
- **Database Logging** - Track all notification attempts
- **Prometheus Metrics** - Notification performance monitoring

## 🔧 Environment Variables

Create a `.env` file:

```env
DATABASE_URL=postgresql://user:password@localhost:5432/frameforge
RABBITMQ_URL=amqp://user:pass@localhost:5672
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
FROM_EMAIL=noreply@frameforge.com
FROM_NAME=FrameForge
MAX_RETRIES=3
NODE_ENV=development
```

## 💻 Development

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Build
npm run build

# Start production
npm start
```

## 📧 Email Templates

- **Job Completed** - Notification when video processing completes
- **Job Failed** - Alert when video processing fails

## 📦 Dependencies

- Nodemailer for email sending
- RabbitMQ for event consumption
- TypeORM for database logging
- Prometheus for metrics

---

**Part of the FrameForge microservices ecosystem**

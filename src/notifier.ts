import nodemailer from 'nodemailer';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AppDataSource } from './database';
import { NotificationLog, NotificationType, DeliveryStatus, User, VideoJob } from '@frameforgetech/shared-contracts';
import { recordNotificationDuration, incrementFailed, incrementRetries } from './metrics';

interface VideoEvent {
  type: 'video.processing.completed' | 'video.processing.failed';
  jobId: string;
  userId: string;
  filename: string;
  frameCount?: number;
  resultUrl?: string;
  errorMessage?: string;
  timestamp: string;
}

// Configure AWS S3 Client
// Only set explicit credentials if provided (for local development)
// Otherwise, SDK will automatically use IAM role from service account (IRSA)
const s3ClientConfig: any = {
  region: process.env.AWS_REGION || 'us-east-1',
};

if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
  s3ClientConfig.credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  };
}

const s3Client = new S3Client(s3ClientConfig);

// Generate presigned URL for S3 object
async function generatePresignedUrl(s3Url: string): Promise<string> {
  try {
    // Parse S3 URL to extract bucket and key
    // Format: https://bucket.s3.region.amazonaws.com/key or s3://bucket/key
    let bucket: string;
    let key: string;

    if (s3Url.startsWith('s3://')) {
      const urlParts = s3Url.substring(5).split('/');
      bucket = urlParts[0];
      key = urlParts.slice(1).join('/');
    } else if (s3Url.includes('.s3.')) {
      const url = new URL(s3Url);
      bucket = url.hostname.split('.')[0];
      key = url.pathname.substring(1); // Remove leading /
    } else {
      console.warn('Invalid S3 URL format, returning original URL:', s3Url);
      return s3Url;
    }

    // Generate presigned URL (valid for 7 days)
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    });

    const presignedUrl = await getSignedUrl(s3Client, command, {
      expiresIn: 604800, // 7 days in seconds
    });

    return presignedUrl;
  } catch (error) {
    console.error('Error generating presigned URL:', error);
    return s3Url; // Return original URL as fallback
  }
}

// Configure SMTP transport
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'localhost',
  port: parseInt(process.env.SMTP_PORT || '1025'),
  secure: process.env.SMTP_SECURE === 'true',
  // MailHog doesn't require authentication
  ...(process.env.SMTP_USER && {
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS || '',
    },
  }),
});

const FROM_EMAIL = process.env.FROM_EMAIL || 'noreply@frameforge.com';
const FROM_NAME = process.env.FROM_NAME || 'FrameForge';
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES || '3');

export async function sendNotification(event: VideoEvent): Promise<void> {
  const startTime = Date.now();
  const retryCount = 0;
  
  try {
    // Get user information
    const userRepo = AppDataSource.getRepository(User);
    const user = await userRepo.findOne({ where: { userId: event.userId } });
    
    if (!user) {
      console.error(`User not found: ${event.userId}`);
      return;
    }
    
    // Create notification log entry
    const notificationRepo = AppDataSource.getRepository(NotificationLog);
    const notification = notificationRepo.create({
      jobId: event.jobId,
      notificationType: event.type === 'video.processing.completed' ? NotificationType.SUCCESS : NotificationType.FAILURE,
      recipientEmail: user.email,
      deliveryStatus: DeliveryStatus.PENDING,
      retryCount: 0,
    });
    
    let savedNotification = await notificationRepo.save(notification);
    
    try {
      // Send email based on event type
      if (event.type === 'video.processing.completed') {
        await sendSuccessEmail(user.email, event);
      } else {
        await sendFailureEmail(user.email, event);
      }
      
      // Update notification status
      savedNotification.deliveryStatus = DeliveryStatus.SENT;
      savedNotification.sentAt = new Date();
      await notificationRepo.save(savedNotification);
      
      const duration = (Date.now() - startTime) / 1000;
      recordNotificationDuration(duration);
      
      console.log(`Notification sent to ${user.email} for job ${event.jobId}`);
      
    } catch (error) {
      // Update notification with error
      savedNotification.deliveryStatus = DeliveryStatus.FAILED;
      savedNotification.errorMessage = error instanceof Error ? error.message : 'Unknown error';
      savedNotification.retryCount = retryCount + 1;
      await notificationRepo.save(savedNotification);
      
      incrementFailed();
      incrementRetries();
      
      throw error;
    }
    
  } catch (error) {
    console.error('Failed to send notification:', error);
    throw error;
  }
}

async function sendSuccessEmail(toEmail: string, event: VideoEvent): Promise<void> {
  const subject = `✅ Video Processing Complete - ${event.filename}`;
  
  // Generate presigned URL for download (valid for 7 days)
  const downloadUrl = event.resultUrl ? await generatePresignedUrl(event.resultUrl) : '';
  
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #4CAF50; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
        .details { background-color: white; padding: 15px; border-radius: 5px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; color: #555; }
        .download-button { display: inline-block; background-color: #4CAF50; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; margin: 20px 0; }
        .footer { text-align: center; color: #777; font-size: 12px; margin-top: 20px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>🎬 Video Processing Complete!</h1>
        </div>
        <div class="content">
          <p>Great news! Your video has been successfully processed.</p>
          
          <div class="details">
            <div class="detail-row">
              <span class="detail-label">Filename:</span>
              <span>${event.filename}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Frames Extracted:</span>
              <span>${event.frameCount || 0}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Job ID:</span>
              <span>${event.jobId}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Completed At:</span>
              <span>${new Date(event.timestamp).toLocaleString()}</span>
            </div>
          </div>
          
          <p style="text-align: center;">
            <a href="${downloadUrl}" class="download-button">Download Results (ZIP)</a>
          </p>
          
          <p style="color: #666; font-size: 14px;">
            The ZIP file contains all extracted frames from your video along with a manifest.json file.
            <strong>This download link is valid for 7 days.</strong>
          </p>
        </div>
        
        <div class="footer">
          <p>This is an automated message from FrameForge Video Processing Service</p>
          <p>© ${new Date().getFullYear()} FrameForge. All rights reserved.</p>
        </div>
      </div>
    </body>
    </html>
  `;
  
  const text = `
Video Processing Complete!

Your video has been successfully processed.

Details:
- Filename: ${event.filename}
- Frames Extracted: ${event.frameCount || 0}
- Job ID: ${event.jobId}
- Completed At: ${new Date(event.timestamp).toLocaleString()}

Download your results: ${downloadUrl}

The ZIP file contains all extracted frames from your video along with a manifest.json file.
This download link is valid for 7 days.

---
This is an automated message from FrameForge Video Processing Service
  `;
  
  await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to: toEmail,
    subject,
    text,
    html,
  });
}

async function sendFailureEmail(toEmail: string, event: VideoEvent): Promise<void> {
  const subject = `❌ Video Processing Failed - ${event.filename}`;
  
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background-color: #f44336; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
        .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
        .details { background-color: white; padding: 15px; border-radius: 5px; margin: 20px 0; }
        .detail-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #eee; }
        .detail-label { font-weight: bold; color: #555; }
        .error-box { background-color: #ffebee; border-left: 4px solid #f44336; padding: 15px; margin: 20px 0; }
        .footer { text-align: center; color: #777; font-size: 12px; margin-top: 20px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>⚠️ Video Processing Failed</h1>
        </div>
        <div class="content">
          <p>Unfortunately, your video processing job encountered an error.</p>
          
          <div class="details">
            <div class="detail-row">
              <span class="detail-label">Filename:</span>
              <span>${event.filename}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Job ID:</span>
              <span>${event.jobId}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">Failed At:</span>
              <span>${new Date(event.timestamp).toLocaleString()}</span>
            </div>
          </div>
          
          <div class="error-box">
            <strong>Error Details:</strong><br>
            ${event.errorMessage || 'Unknown error occurred'}
          </div>
          
          <p style="color: #666; font-size: 14px;">
            <strong>What to do next:</strong><br>
            • Verify that your video file is not corrupted<br>
            • Check that the video format is supported (MP4, AVI, MOV, MKV, WebM)<br>
            • Ensure the file size is within limits (max 500MB)<br>
            • Try uploading your video again
          </p>
        </div>
        
        <div class="footer">
          <p>This is an automated message from FrameForge Video Processing Service</p>
          <p>© ${new Date().getFullYear()} FrameForge. All rights reserved.</p>
        </div>
      </div>
    </body>
    </html>
  `;
  
  const text = `
Video Processing Failed

Unfortunately, your video processing job encountered an error.

Details:
- Filename: ${event.filename}
- Job ID: ${event.jobId}
- Failed At: ${new Date(event.timestamp).toLocaleString()}

Error Details:
${event.errorMessage || 'Unknown error occurred'}

What to do next:
• Verify that your video file is not corrupted
• Check that the video format is supported (MP4, AVI, MOV, MKV, WebM)
• Ensure the file size is within limits (max 500MB)
• Try uploading your video again

---
This is an automated message from FrameForge Video Processing Service
  `;
  
  await transporter.sendMail({
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    to: toEmail,
    subject,
    text,
    html,
  });
}

import nodemailer from 'nodemailer';
import { AppDataSource } from './database';
import { NotificationLog, User, VideoJob } from '@frameforge/shared-contracts';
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

// Configure SMTP transport
const transporter = nodemailer.createTransporter({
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
      userId: event.userId,
      jobId: event.jobId,
      type: 'email',
      recipient: user.email,
      status: 'pending',
      retryCount: 0,
    });
    
    let savedNotification = await notificationRepo.save(notification);
    
    try {
      // Send email based on event type
if (event.type === 'video.processing.completed') {
        await sendSuccessEmail(user.email, event);
        savedNotification.subject = `Video Processing Complete - ${event.filename}`;
      } else {
        await sendFailureEmail(user.email, event);
        savedNotification.subject = `Video Processing Failed - ${event.filename}`;
      }
      
      // Update notification status
      savedNotification.status = 'sent';
      savedNotification.sentAt = new Date();
      await notificationRepo.save(savedNotification);
      
      const duration = (Date.now() - startTime) / 1000;
      recordNotificationDuration(duration);
      
      console.log(`Notification sent to ${user.email} for job ${event.jobId}`);
      
    } catch (error) {
      // Update notification with error
      savedNotification.status = 'failed';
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
            <a href="${event.resultUrl}" class="download-button">Download Results (ZIP)</a>
          </p>
          
          <p style="color: #666; font-size: 14px;">
            The ZIP file contains all extracted frames from your video along with a manifest.json file.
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

Download your results: ${event.resultUrl}

The ZIP file contains all extracted frames from your video along with a manifest.json file.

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

// notifier.test.ts
// All mock factories are fully self-contained (no outer variable refs before hoist).

jest.mock('nodemailer', () => {
  const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'test-id' });
  const createTransport = jest.fn().mockReturnValue({ sendMail: mockSendMail });
  (createTransport as any).__mockSendMail = mockSendMail;
  return { createTransport };
});

jest.mock('@aws-sdk/client-s3', () => {
  const mockSend = jest.fn();
  const S3Client = jest.fn().mockImplementation(() => ({ send: mockSend }));
  (S3Client as any).__mockSend = mockSend;
  return { S3Client, GetObjectCommand: jest.fn((p: any) => p) };
});

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn().mockResolvedValue('https://signed.url/result.zip'),
}));

jest.mock('./database', () => ({
  AppDataSource: { getRepository: jest.fn() },
}));

jest.mock('./metrics', () => ({
  recordNotificationDuration: jest.fn(),
  incrementFailed: jest.fn(),
  incrementRetries: jest.fn(),
  incrementSent: jest.fn(),
}));

jest.mock('@frameforgetech/shared-contracts', () => ({
  User: class {},
  VideoJob: class {},
  NotificationLog: class {},
  NotificationType: { SUCCESS: 'success', FAILURE: 'failure' },
  DeliveryStatus: { PENDING: 'pending', SENT: 'sent', FAILED: 'failed' },
  migrations: [],
}));

import nodemailer from 'nodemailer';
import { S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AppDataSource } from './database';
import * as metrics from './metrics';
import { sendNotification } from './notifier';

// Retrieve mock functions from their factories
const mockSendMail: jest.Mock = (nodemailer.createTransport as any).__mockSendMail;
const mockGetSignedUrl = getSignedUrl as jest.MockedFunction<typeof getSignedUrl>;
const mockGetRepository = AppDataSource.getRepository as jest.MockedFunction<any>;

const mockUserRepo = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
const mockNotificationRepo = { create: jest.fn(), save: jest.fn() };

function makeCompletedEvent(overrides: Partial<Record<string, any>> = {}) {
  return {
    type: 'video.processing.completed' as const,
    jobId: 'job-1',
    userId: 'user-1',
    filename: 'video.mp4',
    frameCount: 30,
    resultUrl: 'https://bucket.s3.us-east-1.amazonaws.com/user-1/job-1/result.zip',
    timestamp: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeFailedEvent(overrides: Partial<Record<string, any>> = {}) {
  return {
    type: 'video.processing.failed' as const,
    jobId: 'job-2',
    userId: 'user-1',
    filename: 'video.mp4',
    errorMessage: 'Processing failed',
    timestamp: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();

  // Default: return mock repos by entity
  mockGetRepository.mockImplementation((Entity: any) => {
    const name = Entity?.name ?? '';
    if (name === 'User') return mockUserRepo;
    return mockNotificationRepo;
  });

  mockUserRepo.findOne.mockResolvedValue({ userId: 'user-1', email: 'user@example.com' });
  mockNotificationRepo.create.mockImplementation((data: any) => ({ ...data }));
  mockNotificationRepo.save.mockImplementation((data: any) => Promise.resolve({ ...data, id: 1 }));

  mockSendMail.mockResolvedValue({ messageId: 'test-id' });
  mockGetSignedUrl.mockResolvedValue('https://signed.url/result.zip' as any);
});

// ─── success email ─────────────────────────────────────────────────────────────

describe('sendNotification — completed event', () => {
  it('sends success email to user', async () => {
    await sendNotification(makeCompletedEvent() as any);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const call = mockSendMail.mock.calls[0][0];
    expect(call.to).toBe('user@example.com');
    expect(call.subject).toContain('Complete');
  });

  it('saves notification log with SENT status', async () => {
    await sendNotification(makeCompletedEvent() as any);
    const savedCalls = mockNotificationRepo.save.mock.calls;
    const lastSave = savedCalls[savedCalls.length - 1][0];
    expect(lastSave.deliveryStatus).toBe('sent');
  });

  it('records notification duration metric', async () => {
    await sendNotification(makeCompletedEvent() as any);
    expect(metrics.recordNotificationDuration).toHaveBeenCalledWith(expect.any(Number));
  });

  it('generates presigned URL for s3:// url format', async () => {
    const event = makeCompletedEvent({ resultUrl: 's3://mybucket/user-1/job-1/result.zip' });
    await sendNotification(event as any);
    expect(mockGetSignedUrl).toHaveBeenCalled();
    const emailCall = mockSendMail.mock.calls[0][0];
    expect(emailCall.html).toContain('https://signed.url/result.zip');
  });

  it('uses resultUrl directly when not an S3 URL', async () => {
    const event = makeCompletedEvent({ resultUrl: 'https://example.com/result.zip' });
    await sendNotification(event as any);
    // getSignedUrl should not be called for non-S3 URLs
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
  });

  it('handles missing resultUrl gracefully', async () => {
    const event = makeCompletedEvent({ resultUrl: undefined });
    await sendNotification(event as any);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });

  it('creates notification log entry initially as PENDING', async () => {
    await sendNotification(makeCompletedEvent() as any);
    const createCall = mockNotificationRepo.create.mock.calls[0][0];
    expect(createCall.deliveryStatus).toBe('pending');
    expect(createCall.jobId).toBe('job-1');
  });
});

// ─── failure email ─────────────────────────────────────────────────────────────

describe('sendNotification — failed event', () => {
  it('sends failure email to user', async () => {
    await sendNotification(makeFailedEvent() as any);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    const call = mockSendMail.mock.calls[0][0];
    expect(call.to).toBe('user@example.com');
    expect(call.subject).toContain('Failed');
  });

  it('saves notification log with SENT status on success', async () => {
    await sendNotification(makeFailedEvent() as any);
    const savedCalls = mockNotificationRepo.save.mock.calls;
    const lastSave = savedCalls[savedCalls.length - 1][0];
    expect(lastSave.deliveryStatus).toBe('sent');
  });

  it('includes error message in failure email', async () => {
    await sendNotification(makeFailedEvent() as any);
    const call = mockSendMail.mock.calls[0][0];
    expect(call.html).toContain('Processing failed');
  });
});

// ─── error handling ────────────────────────────────────────────────────────────

describe('sendNotification — error handling', () => {
  it('returns early when user not found', async () => {
    mockUserRepo.findOne.mockResolvedValue(null);
    // Should not throw, just return early
    await expect(sendNotification(makeCompletedEvent() as any)).resolves.toBeUndefined();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('increments failed metric when email sending fails', async () => {
    mockSendMail.mockRejectedValue(new Error('SMTP error'));
    await expect(sendNotification(makeCompletedEvent() as any)).rejects.toThrow('SMTP error');
    expect(metrics.incrementFailed).toHaveBeenCalled();
  });

  it('increments retries metric when email sending fails', async () => {
    mockSendMail.mockRejectedValue(new Error('SMTP error'));
    await expect(sendNotification(makeCompletedEvent() as any)).rejects.toThrow();
    expect(metrics.incrementRetries).toHaveBeenCalled();
  });

  it('saves notification with FAILED status when email fails', async () => {
    mockSendMail.mockRejectedValue(new Error('SMTP error'));
    await expect(sendNotification(makeCompletedEvent() as any)).rejects.toThrow();
    // Find the save call where deliveryStatus is 'failed'
    const allSaves = mockNotificationRepo.save.mock.calls.map((c: any[]) => c[0]);
    const failedSave = allSaves.find((s: any) => s.deliveryStatus === 'failed');
    expect(failedSave).toBeDefined();
    expect(failedSave.errorMessage).toBe('SMTP error');
  });

  it('handles presigned URL generation failure gracefully', async () => {
    mockGetSignedUrl.mockRejectedValue(new Error('S3 error'));
    // Should still send email with original URL as fallback
    await sendNotification(makeCompletedEvent() as any);
    expect(mockSendMail).toHaveBeenCalledTimes(1);
  });
});

import amqp from 'amqplib';
import { sendNotification } from './notifier';
import { setupMetrics, incrementSent, incrementFailed } from './metrics';

let channel: any;
let connection: any;

const EVENTS_QUEUE = 'video.events';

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

export async function initializeRabbitMQ(): Promise<void> {
  const rabbitmqUrl = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
  
  try {
    console.log('Connecting to RabbitMQ...');
    connection = await amqp.connect(rabbitmqUrl);
    channel = await connection.createChannel();

    // Assert queue exists
    await channel.assertQueue(EVENTS_QUEUE, { durable: true });

    console.log(`RabbitMQ connected. Listening to queue: ${EVENTS_QUEUE}`);

    // Start consuming messages
    await channel.consume(EVENTS_QUEUE, async (msg: amqp.ConsumeMessage | null) => {
      if (!msg) return;

      try {
        const event: VideoEvent = JSON.parse(msg.content.toString());
        console.log(`Received event: ${event.type} for job ${event.jobId}`);

        await sendNotification(event);
        
        // Acknowledge message
        channel.ack(msg);
        incrementSent();
        
      } catch (error) {
        console.error('Error processing event:', error);
        
        // Reject and requeue (up to 3 times)
        const retryCount = ((msg.properties.headers && msg.properties.headers['x-retry-count']) || 0) + 1;
        
        if (retryCount < 3) {
          // Requeue with retry count and delay
          channel.nack(msg, false, false);
          
          // Exponential backoff: 1min, 5min, 15min
          const delays = [60000, 300000, 900000];
          const delay = delays[retryCount - 1] || delays[delays.length - 1];
          
          setTimeout(async () => {
            await channel.sendToQueue(EVENTS_QUEUE, msg.content, {
              headers: { 'x-retry-count': retryCount },
            });
          }, delay);
          
          console.log(`Message requeued (attempt ${retryCount}/3) with ${delay/1000}s delay`);
        } else {
          // Reject after 3 attempts
          channel.nack(msg, false, false);
          incrementFailed();
          console.log(`Message rejected after ${retryCount} attempts`);
        }
      }
    });

    // Handle connection errors
    connection.on('error', (err: Error) => {
      console.error('RabbitMQ connection error:', err);
    });

    connection.on('close', () => {
      console.log('RabbitMQ connection closed. Reconnecting in 5 seconds...');
      setTimeout(initializeRabbitMQ, 5000);
    });

  } catch (error) {
    console.error('Failed to connect to RabbitMQ:', error);
    // Retry connection after 5 seconds
    setTimeout(initializeRabbitMQ, 5000);
    throw error;
  }
}

export async function closeRabbitMQ(): Promise<void> {
  try {
    if (channel) await channel.close();
    if (connection) await connection.close();
  } catch (error) {
    console.error('Error closing RabbitMQ connection:', error);
  }
}

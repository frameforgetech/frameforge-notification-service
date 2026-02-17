import dotenv from 'dotenv';

dotenv.config();

console.log('Notification Service starting...');

// Placeholder for RabbitMQ consumer setup
const startNotifier = async (): Promise<void> => {
  console.log('Notification Service ready to consume messages');
};

startNotifier().catch((error) => {
  console.error('Failed to start Notification Service:', error);
  process.exit(1);
});

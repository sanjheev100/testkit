#!/usr/bin/env node
/**
 * Express.js backend server for Chrome Extension audio transcription.
 * Receives audio chunks via Socket.IO and streams to Deepgram for live transcription.
 */

import express from 'express';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import { createClient, LiveTranscriptionEvents } from '@deepgram/sdk';
import dotenv from 'dotenv';

dotenv.config();

// Configure logging
const log = (level, message, ...args) => {
  const timestamp = new Date().toISOString();
  console.log(`${timestamp} - ${level.toUpperCase()} - ${message}`, ...args);
};

// Deepgram API key - set this in your .env file
const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
if (!DEEPGRAM_API_KEY) {
  log('error', 'DEEPGRAM_API_KEY environment variable not set!');
  process.exit(1);
}

class TranscriptionServer {
  constructor() {
    this.app = express();
    this.server = createServer(this.app);
    
    // Setup Socket.IO with CORS
    this.io = new SocketIOServer(this.server, {
      cors: {
        origin: "*",
        methods: ["GET", "POST"],
        credentials: true
      },
      transports: ['websocket', 'polling']
    });

    // Store active connections and their Deepgram connections
    this.connections = new Map();
    
    // Initialize Deepgram client
    this.deepgram = createClient(DEEPGRAM_API_KEY);
    
    this.setupMiddleware();
    this.setupRoutes();
    this.setupSocketHandlers();
  }

  setupMiddleware() {
    // Enable CORS for all routes
    this.app.use(cors({
      origin: "*",
      credentials: true
    }));
    
    // Parse JSON bodies
    this.app.use(express.json());
    
    // Logging middleware
    this.app.use((req, res, next) => {
      log('info', `${req.method} ${req.path} - ${req.ip}`);
      next();
    });
  }

  setupRoutes() {
    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({ 
        status: 'healthy', 
        service: 'transcription',
        timestamp: new Date().toISOString(),
        connections: this.connections.size
      });
    });

    // Root endpoint
    this.app.get('/', (req, res) => {
      res.send(`
        <html>
          <head><title>Transcription Server</title></head>
          <body>
            <h1>Real-time Transcription Server</h1>
            <p>Server is running and ready to accept connections.</p>
            <p>Active connections: ${this.connections.size}</p>
            <p>Time: ${new Date().toISOString()}</p>
          </body>
        </html>
      `);
    });
  }

  setupSocketHandlers() {
    this.io.on('connection', (socket) => {
      log('info', `Client connected: ${socket.id}`);
      
      // Initialize connection info
      this.connections.set(socket.id, {
        deepgramLive: null,
        isTranscribing: false,
        connectedAt: new Date()
      });

      // Send welcome message
      socket.emit('connected', { 
        message: 'Connected to transcription server',
        socketId: socket.id 
      });

      // Handle start transcription
      socket.on('start_transcription', async (data) => {
        log('info', `Starting transcription for ${socket.id}`, data);
        await this.startDeepgramConnection(socket, data);
      });

      // Handle stop transcription
      socket.on('stop_transcription', async () => {
        log('info', `Stopping transcription for ${socket.id}`);
        await this.stopDeepgramConnection(socket.id);
      });

      // Handle audio data
      socket.on('audio_data', async (data) => {
        await this.handleAudioData(socket.id, data);
      });

      // Handle disconnect
      socket.on('disconnect', async (reason) => {
        log('info', `Client disconnected: ${socket.id}, reason: ${reason}`);
        await this.cleanupConnection(socket.id);
      });

      // Handle errors
      socket.on('error', (error) => {
        log('error', `Socket error for ${socket.id}:`, error);
      });
    });
  }

  async startDeepgramConnection(socket, config = {}) {
    try {
      const connectionInfo = this.connections.get(socket.id);
      if (!connectionInfo) {
        return;
      }

      // If already transcribing, stop the previous connection
      if (connectionInfo.isTranscribing) {
        await this.stopDeepgramConnection(socket.id);
      }

      // Configure Deepgram options
      const deepgramLive = this.deepgram.listen.live({
        model: 'nova-2',
        language: 'en-US',
        smart_format: true,
        encoding: 'webm-opus',
        sample_rate: 16000,
        channels: 1,
        interim_results: true,
        utterance_end_ms: 1000,
        vad_events: true,
        endpointing: 300,
        ...config // Allow override from client
      });

      // Set up event handlers
      deepgramLive.addListener(LiveTranscriptionEvents.Open, () => {
        log('info', `Deepgram connection opened for ${socket.id}`);
        connectionInfo.isTranscribing = true;
        socket.emit('transcription_started', { 
          message: 'Transcription started successfully' 
        });
      });

      deepgramLive.addListener(LiveTranscriptionEvents.Transcript, (data) => {
        const transcript = data.channel?.alternatives?.[0]?.transcript;
        if (transcript && transcript.length > 0) {
          const transcriptionData = {
            text: transcript,
            is_final: data.is_final || false,
            confidence: data.channel?.alternatives?.[0]?.confidence,
            words: data.channel?.alternatives?.[0]?.words,
            timestamp: Date.now()
          };

          log('info', `Transcription for ${socket.id}: "${transcript}" (final: ${transcriptionData.is_final})`);
          socket.emit('transcription', transcriptionData);
        }
      });

      deepgramLive.addListener(LiveTranscriptionEvents.Metadata, (data) => {
        log('info', `Deepgram metadata for ${socket.id}:`, data);
        socket.emit('transcription_metadata', data);
      });

      deepgramLive.addListener(LiveTranscriptionEvents.SpeechStarted, () => {
        log('info', `Speech started for ${socket.id}`);
        socket.emit('speech_started', { timestamp: Date.now() });
      });

      deepgramLive.addListener(LiveTranscriptionEvents.UtteranceEnd, (data) => {
        log('info', `Utterance ended for ${socket.id}`);
        socket.emit('utterance_end', { 
          transcript: data.channel?.alternatives?.[0]?.transcript,
          timestamp: Date.now()
        });
      });

      deepgramLive.addListener(LiveTranscriptionEvents.Close, () => {
        log('info', `Deepgram connection closed for ${socket.id}`);
        connectionInfo.isTranscribing = false;
        socket.emit('transcription_stopped', { 
          message: 'Transcription stopped' 
        });
      });

      deepgramLive.addListener(LiveTranscriptionEvents.Error, (error) => {
        log('error', `Deepgram error for ${socket.id}:`, error);
        connectionInfo.isTranscribing = false;
        socket.emit('error', { 
          message: 'Transcription error', 
          error: error.message 
        });
      });

      // Store the connection
      connectionInfo.deepgramLive = deepgramLive;

      log('info', `Deepgram connection initialized for ${socket.id}`);

    } catch (error) {
      log('error', `Failed to start Deepgram connection for ${socket.id}:`, error);
      socket.emit('error', { 
        message: 'Failed to start transcription', 
        error: error.message 
      });
    }
  }

  async stopDeepgramConnection(socketId) {
    try {
      const connectionInfo = this.connections.get(socketId);
      if (!connectionInfo) {
        return;
      }

      if (connectionInfo.deepgramLive) {
        // Close the Deepgram connection
        connectionInfo.deepgramLive.finish();
        connectionInfo.deepgramLive.removeAllListeners();
        connectionInfo.deepgramLive = null;
      }

      connectionInfo.isTranscribing = false;
      log('info', `Deepgram connection stopped for ${socketId}`);

    } catch (error) {
      log('error', `Error stopping Deepgram connection for ${socketId}:`, error);
    }
  }

  async handleAudioData(socketId, data) {
    try {
      const connectionInfo = this.connections.get(socketId);
      if (!connectionInfo || !connectionInfo.isTranscribing || !connectionInfo.deepgramLive) {
        return;
      }

      // Convert audio data back to Buffer
      const audioBuffer = Buffer.from(data.data);
      
      // Send to Deepgram
      if (connectionInfo.deepgramLive.getReadyState() === 1) { // WebSocket.OPEN
        connectionInfo.deepgramLive.send(audioBuffer);
      }

    } catch (error) {
      log('error', `Error processing audio data for ${socketId}:`, error);
      const socket = this.io.sockets.sockets.get(socketId);
      if (socket) {
        socket.emit('error', { 
          message: 'Audio processing error', 
          error: error.message 
        });
      }
    }
  }

  async cleanupConnection(socketId) {
    try {
      await this.stopDeepgramConnection(socketId);
      this.connections.delete(socketId);
      log('info', `Connection cleaned up for ${socketId}`);
    } catch (error) {
      log('error', `Error cleaning up connection for ${socketId}:`, error);
    }
  }

  start(port = 5000) {
    this.server.listen(port, () => {
      log('info', `Transcription server listening on port ${port}`);
      log('info', `Health check available at: http://localhost:${port}/health`);
      log('info', `Socket.IO endpoint: http://localhost:${port}`);
    });

    // Graceful shutdown
    const shutdown = async (signal) => {
      log('info', `Received ${signal}. Shutting down gracefully...`);
      
      // Close all Deepgram connections
      for (const [socketId] of this.connections) {
        await this.cleanupConnection(socketId);
      }
      
      this.server.close(() => {
        log('info', 'Server closed');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  }
}

// Start the server
const server = new TranscriptionServer();
server.start(process.env.PORT || 5000);
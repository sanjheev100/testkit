// Simplified popup.js - UI only, no media capture
class TranscriptionUI {
  constructor() {
    this.isRecording = false;
    this.isConnected = false;
    this.transcript = '';
    
    this.elements = {
      startBtn: document.getElementById('startBtn'),
      stopBtn: document.getElementById('stopBtn'),
      status: document.getElementById('status'),
      transcript: document.getElementById('transcript'),
      clearBtn: document.getElementById('clearBtn'),
      includeMic: document.getElementById('includeMic')
    };
    
    this.initializeUI();
    this.setupOffscreenConnection();
  }

  initializeUI() {
    this.elements.startBtn.addEventListener('click', () => this.startRecording());
    this.elements.stopBtn.addEventListener('click', () => this.stopRecording());
    this.elements.clearBtn.addEventListener('click', () => this.clearTranscript());
    
    // Listen for messages from offscreen document
    chrome.runtime.onMessage.addListener((message) => {
      this.handleMessage(message);
    });
    
    this.updateUI();
  }

async setupOffscreenConnection() {
  try {
    console.log('Setting up offscreen connection...');
    
    // First, trigger offscreen document creation via background script
    console.log('Requesting background to create offscreen document...');
    const createResponse = await this.sendMessageToBackground({ action: 'createOffscreen' });
    console.log('Create offscreen response:', createResponse);
    
    // Give more time for offscreen document to load
    setTimeout(async () => {
      try {
        console.log('Sending connectSocket message...');
        const response = await chrome.runtime.sendMessage({ action: 'connectSocket' });
        console.log('Connect socket response:', response);
        
        if (!response || !response.success) {
          console.error('Failed to setup offscreen connection:', response);
          this.updateStatus('Failed to connect to server', 'disconnected');
        } else {
          this.updateStatus('Connecting to server...', 'disconnected');
        }
      } catch (error) {
        console.error('Error sending connectSocket message:', error);
        this.updateStatus('Failed to setup connection', 'disconnected');
      }
    }, 2000); // Increased delay to 2 seconds
    
  } catch (error) {
    console.error('Failed to setup offscreen connection:', error);
    this.updateStatus('Connection setup failed', 'disconnected');
  }
}


  handleMessage(message) {
    console.log('Popup received message:', message);
    
    switch (message.type) {
      case 'socketConnected':
        this.isConnected = true;
        this.updateStatus('Connected to server', 'connected');
        this.updateUI();
        break;
      case 'socketDisconnected':
        this.isConnected = false;
        this.updateStatus('Disconnected from server', 'disconnected');
        this.updateUI();
        break;
      case 'socketError':
        this.isConnected = false;
        this.updateStatus('Connection error: ' + (message.data?.message || 'Unknown error'), 'disconnected');
        this.updateUI();
        break;
      case 'transcription':
        this.handleTranscription(message.data);
        break;
      case 'recordingError':
        this.updateStatus('Recording error: ' + (message.data?.message || 'Unknown error'), 'disconnected');
        if (this.isRecording) {
          this.isRecording = false;
          this.updateUI();
        }
        break;
    }
  }

  async startRecording() {
    if (!this.isConnected || this.isRecording) return;

    try {
      // Debug: Check current tab status
      const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      console.log('Current tab info:', {
        url: currentTab?.url,
        audible: currentTab?.audible,
        mutedInfo: currentTab?.mutedInfo
      });

      if (!currentTab?.audible) {
        console.error('Please start playing audio/video in the current tab first');
        this.updateStatus('Tab must be playing audio to capture', 'disconnected');
        return;
      }

      this.updateStatus('Starting recording...', 'recording');
      this.elements.startBtn.disabled = true;

      const response = await this.sendMessageToBackground({
        action: 'startRecording',
        includeMicrophone: this.elements.includeMic.checked
      });

      if (response && response.success) {
        this.isRecording = true;
        this.updateStatus('Recording...', 'recording');
        this.updateUI();
        this.clearTranscript();
        console.log('Recording started successfully');
      } else {
        throw new Error(response?.error || 'Failed to start recording');
      }
    } catch (error) {
      console.error('Failed to start recording:', error);
      this.updateStatus('Failed to start recording: ' + error.message, 'disconnected');
      this.elements.startBtn.disabled = false;
    }
  }

  async stopRecording() {
    if (!this.isRecording) return;

    try {
      this.elements.stopBtn.disabled = true;
      
      const response = await this.sendMessageToBackground({ action: 'stopRecording' });
      
      this.isRecording = false;
      this.updateStatus(this.isConnected ? 'Connected to server' : 'Disconnected from server', 
                       this.isConnected ? 'connected' : 'disconnected');
      this.updateUI();
      
      console.log('Recording stopped');
    } catch (error) {
      console.error('Failed to stop recording:', error);
    }
  }

  handleTranscription(data) {
    if (!data || !data.text) return;
    
    if (data.is_final) {
      const newText = data.text.trim();
      if (newText) {
        this.transcript += (this.transcript ? ' ' : '') + newText + '.\n';
      }
    } else {
      // Interim transcription - show in real-time but don't add to final transcript
      const displayText = this.transcript + (this.transcript && data.text ? ' ' : '') + data.text;
      this.updateTranscriptDisplay(displayText);
      return;
    }
    
    this.updateTranscriptDisplay(this.transcript);
  }

  updateTranscriptDisplay(text = null) {
    const displayText = text !== null ? text : this.transcript;
    
    if (displayText.trim()) {
      this.elements.transcript.textContent = displayText;
      this.elements.transcript.classList.remove('empty');
    } else {
      this.elements.transcript.textContent = this.isRecording 
        ? 'Listening...' 
        : 'Transcript will appear here when recording starts...';
      this.elements.transcript.classList.add('empty');
    }
    
    // Auto-scroll to bottom
    this.elements.transcript.parentElement.scrollTop = 
      this.elements.transcript.parentElement.scrollHeight;
  }

  clearTranscript() {
    this.transcript = '';
    this.updateTranscriptDisplay();
  }

  updateStatus(message, className = 'disconnected') {
    this.elements.status.textContent = message;
    this.elements.status.className = `status ${className}`;
  }

  updateUI() {
    // Update button states
    this.elements.startBtn.disabled = this.isRecording || !this.isConnected;
    this.elements.stopBtn.disabled = !this.isRecording;
    this.elements.includeMic.disabled = this.isRecording;
    
    // Update start button text
    if (!this.isConnected) {
      this.elements.startBtn.textContent = 'Server Disconnected';
    } else if (this.isRecording) {
      this.elements.startBtn.textContent = 'Recording...';
    } else {
      this.elements.startBtn.textContent = 'Start Recording';
    }
  }

  sendMessageToBackground(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        resolve(response || { success: false, error: 'No response' });
      });
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  console.log('Popup DOM loaded, initializing TranscriptionUI...');
  new TranscriptionUI();
});

window.addEventListener('beforeunload', () => {
  console.log('Popup closing');
});

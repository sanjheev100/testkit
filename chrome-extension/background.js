// Modified background.js for offscreen document approach
class AudioCaptureManager {
  constructor() {
    this.isRecording = false;
    this.currentTabId = null;
    this.offscreenDocumentCreated = false;
    
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      this.handleMessage(message, sender, sendResponse);
      return true;
    });
  }

  async handleMessage(message, sender, sendResponse) {
    try {
      switch (message.action) {
        case 'createOffscreen':
          console.log('Creating offscreen document...');
          await this.createOffscreenDocument();
          sendResponse({ success: true });
          break;
        case 'startRecording':
          const result = await this.startRecording(message.includeMicrophone);
          sendResponse({ success: true, data: result });
          break;
        case 'stopRecording':
          await this.stopRecording();
          sendResponse({ success: true });
          break;
        case 'getStatus':
          sendResponse({ 
            success: true, 
            data: { 
              isRecording: this.isRecording
            } 
          });
          break;
        default:
          sendResponse({ success: false, error: 'Unknown action' });
      }
    } catch (error) {
      console.error('Error handling message:', error);
      sendResponse({ success: false, error: error.message });
    }
  }

  async createOffscreenDocument() {
    console.log('createOffscreenDocument called, current state:', this.offscreenDocumentCreated);
    
    if (this.offscreenDocumentCreated) {
      console.log('Offscreen document already exists');
      return;
    }
    
    try {
      console.log('Creating new offscreen document...');
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['USER_MEDIA'],
        justification: 'Recording tab and microphone audio for transcription'
      });
      
      this.offscreenDocumentCreated = true;
      console.log('✅ Offscreen document created successfully');
    } catch (error) {
      if (error.message.includes('Only a single offscreen')) {
        // Document already exists
        this.offscreenDocumentCreated = true;
        console.log('✅ Offscreen document already exists');
      } else {
        console.error('❌ Failed to create offscreen document:', error);
        throw error;
      }
    }
  }

// Get stream ID
const streamId = await new Promise((resolve, reject) => {
  chrome.tabCapture.getMediaStreamId({
    consumerTabId: tab.id
  }, (streamId) => {
    if (chrome.runtime.lastError) {
      console.error('tabCapture error:', chrome.runtime.lastError);
      reject(new Error(chrome.runtime.lastError.message));
    } else if (!streamId) {
      reject(new Error('Failed to get media stream ID')); // FIXED: Added opening parenthesis
    } else {
      resolve(streamId);
    }
  });
});


  async stopRecording() {
    if (!this.isRecording) return;

    try {
      // Send stop request to offscreen document
      await chrome.runtime.sendMessage({
        action: 'stopCapture'
      });

      this.isRecording = false;
      this.currentTabId = null;
      console.log('Recording stopped');
    } catch (error) {
      console.error('Failed to stop recording:', error);
    }
  }

  cleanup() {
    this.isRecording = false;
    this.currentTabId = null;
  }
}

const audioCaptureManager = new AudioCaptureManager();
console.log('Background script loaded');

chrome.runtime.onStartup.addListener(() => {
  console.log('Extension startup');
});

chrome.runtime.onInstalled.addListener(() => {
  console.log('Extension installed');
});

// offscreen.js - Handles actual media capture and Socket.IO connection
let mediaRecorder = null;
let audioContext = null;
let tabStream = null;
let micStream = null;
let socket = null;
let isRecording = false;

console.log('Offscreen document loaded');

// Listen for messages from popup/background
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleOffscreenMessage(message, sender, sendResponse);
  return true;
});

async function handleOffscreenMessage(message, sender, sendResponse) {
  console.log('Offscreen received message:', message);
  
  try {
    switch (message.action) {
      case 'connectSocket':
        console.log('Connecting to socket...');
        connectToSocket();
        sendResponse({ success: true });
        break;
      case 'startCapture':
        await startCapture(message.streamId, message.includeMicrophone);
        sendResponse({ success: true });
        break;
      case 'stopCapture':
        await stopCapture();
        sendResponse({ success: true });
        break;
      default:
        console.log('Unknown action:', message.action);
        sendResponse({ success: false, error: 'Unknown action' });
    }
  } catch (error) {
    console.error('Offscreen error:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Enhanced connectToSocket function
function connectToSocket() {
  console.log('=== ATTEMPTING SOCKET CONNECTION ===');
  console.log('Socket.IO available:', typeof io !== 'undefined');
  
  if (typeof io === 'undefined') {
    console.error('❌ Socket.IO library not found in offscreen document');
    // Try loading it dynamically
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('socket.io.min.js');
    script.onload = () => {
      console.log('✅ Socket.IO loaded dynamically, retrying connection...');
      setTimeout(connectToSocket, 500);
    };
    script.onerror = () => {
      console.error('❌ Failed to load Socket.IO dynamically');
      notifyPopup('socketError', { message: 'Socket.IO library failed to load' });
    };
    document.head.appendChild(script);
    return;
  }
  
  if (socket && socket.connected) {
    console.log('Socket already connected');
    return;
  }
  
  console.log('Creating socket to http://localhost:5000...');
  
  socket = io('http://localhost:5000', {
    transports: ['polling'], // Use polling first for debugging
    timeout: 10000,
    forceNew: true
  });
  
  socket.on('connect', () => {
    console.log('✅ Offscreen connected to server, ID:', socket.id);
    notifyPopup('socketConnected');
  });
  
  socket.on('disconnect', (reason) => {
    console.log('❌ Offscreen disconnected, reason:', reason);
    notifyPopup('socketDisconnected');
  });
  
  socket.on('connect_error', (error) => {
    console.error('❌ Offscreen connection error:', error);
    notifyPopup('socketDisconnected');
  });
}


function notifyPopup(type, data = null) {
  chrome.runtime.sendMessage({ 
    type: type,
    data: data,
    target: 'popup'
  }).catch(err => {
    // Popup might be closed, this is normal
    console.log('Popup notification failed (popup might be closed):', err.message);
  });
}

async function startCapture(streamId, includeMicrophone) {
  try {
    console.log('Starting capture with streamId:', streamId);

    // Get tab audio stream using the stream ID
    tabStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });

    if (!tabStream) {
      throw new Error('Failed to get tab audio stream');
    }

    console.log('Tab stream obtained');

    // Create audio context
    audioContext = new AudioContext();
    const destination = audioContext.createMediaStreamDestination();

    // Connect tab audio
    const tabSource = audioContext.createMediaStreamSource(tabStream);
    const tabGain = audioContext.createGain();
    tabGain.gain.value = 1.0;
    tabSource.connect(tabGain).connect(destination);

    console.log('Tab audio connected');

    // Optionally add microphone
    if (includeMicrophone) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });

        const micSource = audioContext.createMediaStreamSource(micStream);
        const micGain = audioContext.createGain();
        micGain.gain.value = 0.8;
        micSource.connect(micGain).connect(destination);

        console.log('Microphone audio added to mix');
      } catch (micError) {
        console.warn('Failed to capture microphone, continuing with tab audio only:', micError);
      }
    }

    // Set up MediaRecorder
    const options = {
      mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') 
        ? 'audio/webm;codecs=opus' 
        : 'audio/webm',
      audioBitsPerSecond: 64000
    };

    mediaRecorder = new MediaRecorder(destination.stream, options);

    mediaRecorder.ondataavailable = async (event) => {
      if (event.data && event.data.size > 0 && socket && socket.connected) {
        try {
          const arrayBuffer = await event.data.arrayBuffer();
          const audioData = new Uint8Array(arrayBuffer);
          
          socket.emit('audio_data', {
            data: Array.from(audioData),
            timestamp: Date.now()
          });
        } catch (error) {
          console.error('Error sending audio data:', error);
        }
      }
    };

    mediaRecorder.onerror = (event) => {
      console.error('MediaRecorder error:', event.error);
      notifyPopup('recordingError', { message: event.error.message });
    };

    mediaRecorder.onstop = () => {
      console.log('MediaRecorder stopped');
      cleanup();
    };

    // Start recording
    mediaRecorder.start(100); // 100ms chunks for real-time
    isRecording = true;

    console.log('MediaRecorder started');

    // Notify server
    if (socket && socket.connected) {
      socket.emit('start_transcription', {
        sampleRate: audioContext.sampleRate,
        encoding: 'webm_opus'
      });
      console.log('Notified server to start transcription');
    }

  } catch (error) {
    console.error('Failed to start capture:', error);
    cleanup();
    throw error;
  }
}

async function stopCapture() {
  console.log('Stopping capture...');
  
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
  
  if (socket && socket.connected) {
    socket.emit('stop_transcription');
    console.log('Notified server to stop transcription');
  }
  
  cleanup();
  isRecording = false;
}

function cleanup() {
  console.log('Cleaning up media resources...');
  
  if (tabStream) {
    tabStream.getTracks().forEach(track => track.stop());
    tabStream = null;
  }
  
  if (micStream) {
    micStream.getTracks().forEach(track => track.stop());
    micStream = null;
  }
  
  if (audioContext && audioContext.state !== 'closed') {
    audioContext.close().catch(console.error);
    audioContext = null;
  }
  
  mediaRecorder = null;
}

// Auto-connect to socket when offscreen document loads
connectToSocket();

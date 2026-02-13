'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { FiMic, FiMicOff, FiVolume2, FiVolumeX, FiClock, FiSettings, FiX, FiStopCircle, FiSearch, FiTrash2, FiMessageCircle, FiPhone, FiPhoneOff, FiUpload, FiFile, FiGlobe, FiCheckCircle, FiAlertCircle } from 'react-icons/fi'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { useRAGKnowledgeBase, validateFile } from '@/lib/ragKnowledgeBase'

// ─── Constants ───────────────────────────────────────────────────────────────
const AGENT_ID = '698f0622ed4ba4329f382748'
const RAG_ID = '698f05b3869797813b07eafa'
const VOICE_SESSION_URL = 'https://voice-sip.studio.lyzr.ai/session/start'
const HISTORY_STORAGE_KEY = 'voice_assistant_history'

// ─── Types ───────────────────────────────────────────────────────────────────
type SessionState = 'idle' | 'connecting' | 'listening' | 'processing' | 'speaking' | 'error'

interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  timestamp: string
}

interface ConversationSession {
  id: string
  messages: TranscriptMessage[]
  startTime: string
  endTime?: string
  duration?: number
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function generateId(): string {
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15)
}

function floatTo16BitPCM(float32Array: Float32Array): Int16Array {
  const int16Array = new Int16Array(float32Array.length)
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]))
    int16Array[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return int16Array
}

function int16ToBase64(int16Array: Int16Array): string {
  const bytes = new Uint8Array(int16Array.buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
  } catch {
    return ''
  }
}

function formatDuration(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return '0s'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  if (m === 0) return `${s}s`
  return `${m}m ${s}s`
}

function loadHistory(): ConversationSession[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveHistory(sessions: ConversationSession[]) {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(sessions))
  } catch {
    // storage full or unavailable
  }
}

// ─── Sub-components ──────────────────────────────────────────────────────────

function WaveformBars({ active, count = 5 }: { active: boolean; count?: number }) {
  return (
    <div className="flex items-center gap-[3px] h-6">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className={cn(
            "w-[3px] rounded-full transition-all duration-150",
            active ? "bg-emerald-400" : "bg-muted-foreground/30"
          )}
          style={active ? {
            animation: `waveform 0.8s ease-in-out ${i * 0.12}s infinite`,
          } : { height: '4px' }}
        />
      ))}
    </div>
  )
}

function StatusIndicator({ state }: { state: SessionState }) {
  const labels: Record<SessionState, string> = {
    idle: 'Ready',
    connecting: 'Connecting...',
    listening: 'Listening...',
    processing: 'Processing...',
    speaking: 'Speaking...',
    error: 'Error',
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-2">
        {state === 'listening' && <WaveformBars active={true} count={5} />}
        {state === 'speaking' && <WaveformBars active={true} count={7} />}
        {state === 'processing' && (
          <div className="w-5 h-5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
        )}
        {state === 'connecting' && (
          <div className="w-5 h-5 border-2 border-emerald-400/50 border-t-emerald-400 rounded-full animate-spin" />
        )}
        {state === 'idle' && (
          <div className="w-2 h-2 rounded-full bg-emerald-400/60 animate-pulse" />
        )}
        {state === 'error' && (
          <div className="w-2 h-2 rounded-full bg-red-400" />
        )}
        <span className={cn(
          "text-sm font-medium",
          state === 'error' ? 'text-red-400' : 'text-muted-foreground'
        )}>
          {labels[state]}
        </span>
      </div>
    </div>
  )
}

function TranscriptBubble({ message }: { message: TranscriptMessage }) {
  const isUser = message.role === 'user'
  return (
    <div
      className={cn(
        "flex w-full",
        isUser ? 'justify-end' : 'justify-start'
      )}
      style={{ animation: 'fade-in-up 0.3s ease-out forwards' }}
    >
      <div className={cn(
        "max-w-[80%] rounded-2xl px-4 py-3 space-y-1",
        isUser
          ? 'bg-emerald-900/40 border border-emerald-700/30 text-foreground'
          : 'bg-card border border-border text-card-foreground'
      )}>
        <p className="text-sm leading-relaxed whitespace-pre-wrap">{message?.text ?? ''}</p>
        <p className={cn(
          "text-[10px]",
          isUser ? 'text-emerald-400/50 text-right' : 'text-muted-foreground/50'
        )}>
          {formatTimestamp(message?.timestamp ?? '')}
        </p>
      </div>
    </div>
  )
}

function SessionCard({
  session,
  onSelect,
  onDelete,
  isSelected,
}: {
  session: ConversationSession
  onSelect: () => void
  onDelete: (e: React.MouseEvent) => void
  isSelected: boolean
}) {
  const firstMessage = Array.isArray(session?.messages) && session.messages.length > 0
    ? session.messages[0]?.text ?? ''
    : ''
  const messageCount = Array.isArray(session?.messages) ? session.messages.length : 0
  const preview = firstMessage.length > 60 ? firstMessage.substring(0, 60) + '...' : firstMessage

  return (
    <button
      onClick={onSelect}
      className={cn(
        "w-full text-left p-3 rounded-lg border transition-all duration-200 group",
        isSelected
          ? 'bg-emerald-900/30 border-emerald-700/40'
          : 'bg-card/50 border-border/50 hover:bg-card hover:border-border'
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs text-muted-foreground">{formatDate(session?.startTime ?? '')}</span>
            {session?.duration != null && (
              <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
                {formatDuration(session.duration)}
              </Badge>
            )}
          </div>
          <p className="text-sm text-foreground truncate">{preview || 'Empty conversation'}</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {messageCount} message{messageCount !== 1 ? 's' : ''}
          </p>
        </div>
        <button
          onClick={onDelete}
          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/20 transition-opacity"
          aria-label="Delete session"
        >
          <FiTrash2 className="w-3.5 h-3.5 text-muted-foreground hover:text-destructive" />
        </button>
      </div>
    </button>
  )
}

// ─── Main Page Component ─────────────────────────────────────────────────────
export default function Page() {
  // ─── State ───────────────────────────────────────────────────────────────
  const [sessionState, setSessionState] = useState<SessionState>('idle')
  const [messages, setMessages] = useState<TranscriptMessage[]>([])
  const [isMuted, setIsMuted] = useState(false)
  const [isSpeakerOff, setIsSpeakerOff] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [history, setHistory] = useState<ConversationSession[]>([])
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null)
  const [historySearch, setHistorySearch] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null)
  const [sessionStartTime, setSessionStartTime] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [crawlUrl, setCrawlUrl] = useState('')
  const [crawlStatus, setCrawlStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [crawlMessage, setCrawlMessage] = useState('')
  const [uploadStatus, setUploadStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
  const [uploadMessage, setUploadMessage] = useState('')

  // ─── Knowledge Base Hook ──────────────────────────────────────────────────
  const { documents, loading: kbLoading, error: kbError, fetchDocuments, uploadDocument, removeDocuments, crawlSite } = useRAGKnowledgeBase()

  // ─── Refs ────────────────────────────────────────────────────────────────
  const wsRef = useRef<WebSocket | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const nextPlayTimeRef = useRef<number>(0)
  const sampleRateRef = useRef<number>(24000)
  const isMutedRef = useRef<boolean>(false)
  const isSpeakerOffRef = useRef<boolean>(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const sessionActiveRef = useRef<boolean>(false)
  const silentGainRef = useRef<GainNode | null>(null)
  const playbackGainRef = useRef<GainNode | null>(null)
  const currentSessionIdRef = useRef<string | null>(null)
  const sessionStartTimeRef = useRef<string | null>(null)
  const messagesRef = useRef<TranscriptMessage[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)

  // ─── Effects ─────────────────────────────────────────────────────────────
  // Load history on mount
  useEffect(() => {
    setHistory(loadHistory())
  }, [])

  // Fetch KB documents when settings panel opens
  useEffect(() => {
    if (showSettings) {
      fetchDocuments(RAG_ID)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings])

  // Sync muted ref
  useEffect(() => {
    isMutedRef.current = isMuted
  }, [isMuted])

  // Sync speaker ref
  useEffect(() => {
    isSpeakerOffRef.current = isSpeakerOff
    if (playbackGainRef.current) {
      playbackGainRef.current.gain.value = isSpeakerOff ? 0 : 1
    }
  }, [isSpeakerOff])

  // Auto-scroll on new messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages])

  // Sync session refs
  useEffect(() => {
    currentSessionIdRef.current = currentSessionId
  }, [currentSessionId])

  useEffect(() => {
    sessionStartTimeRef.current = sessionStartTime
  }, [sessionStartTime])

  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cleanupSessionResources()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── Cleanup Session Resources ──────────────────────────────────────────
  const cleanupSessionResources = useCallback(() => {
    sessionActiveRef.current = false

    if (wsRef.current) {
      try { wsRef.current.close() } catch { /* ignore */ }
      wsRef.current = null
    }

    if (processorRef.current) {
      try { processorRef.current.disconnect() } catch { /* ignore */ }
      processorRef.current = null
    }

    if (silentGainRef.current) {
      try { silentGainRef.current.disconnect() } catch { /* ignore */ }
      silentGainRef.current = null
    }

    if (playbackGainRef.current) {
      try { playbackGainRef.current.disconnect() } catch { /* ignore */ }
      playbackGainRef.current = null
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop())
      mediaStreamRef.current = null
    }

    if (audioContextRef.current) {
      try { audioContextRef.current.close() } catch { /* ignore */ }
      audioContextRef.current = null
    }

    nextPlayTimeRef.current = 0
  }, [])

  // ─── Audio Playback ──────────────────────────────────────────────────────
  const playAudioChunk = useCallback((base64Audio: string) => {
    const audioCtx = audioContextRef.current
    if (!audioCtx || isSpeakerOffRef.current) return

    try {
      const binaryString = atob(base64Audio)
      const bytes = new Uint8Array(binaryString.length)
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i)
      }

      const int16Array = new Int16Array(bytes.buffer)
      const float32Array = new Float32Array(int16Array.length)
      for (let i = 0; i < int16Array.length; i++) {
        float32Array[i] = int16Array[i] / 32768
      }

      if (float32Array.length === 0) return

      const audioBuffer = audioCtx.createBuffer(1, float32Array.length, sampleRateRef.current)
      audioBuffer.getChannelData(0).set(float32Array)

      const source = audioCtx.createBufferSource()
      source.buffer = audioBuffer

      if (playbackGainRef.current) {
        source.connect(playbackGainRef.current)
      } else {
        source.connect(audioCtx.destination)
      }

      const currentTime = audioCtx.currentTime
      const startTime = Math.max(currentTime, nextPlayTimeRef.current)
      source.start(startTime)
      nextPlayTimeRef.current = startTime + audioBuffer.duration
    } catch (err) {
      console.error('Audio playback error:', err)
    }
  }, [])

  // ─── Save Session to History ─────────────────────────────────────────────
  const saveSessionToHistory = useCallback(() => {
    const currentMsgs = messagesRef.current
    const sid = currentSessionIdRef.current
    const startTs = sessionStartTimeRef.current

    if (currentMsgs.length > 0 && sid) {
      const endTime = new Date().toISOString()
      const startMs = startTs ? new Date(startTs).getTime() : Date.now()
      const endMs = new Date(endTime).getTime()
      const duration = Math.floor((endMs - startMs) / 1000)

      const session: ConversationSession = {
        id: sid,
        messages: currentMsgs,
        startTime: startTs || new Date().toISOString(),
        endTime,
        duration,
      }

      setHistory(prev => {
        const updated = [session, ...prev].slice(0, 50)
        saveHistory(updated)
        return updated
      })
    }
  }, [])

  // ─── End Session ────────────────────────────────────────────────────────
  const endSession = useCallback(() => {
    saveSessionToHistory()
    cleanupSessionResources()
    setSessionState('idle')
    setCurrentSessionId(null)
    setSessionStartTime(null)
  }, [cleanupSessionResources, saveSessionToHistory])

  // ─── WebSocket Message Handler ───────────────────────────────────────────
  const handleWsMessage = useCallback((event: MessageEvent) => {
    try {
      const msg = JSON.parse(event.data)

      if (msg.type === 'audio' && msg.audio) {
        setSessionState('speaking')
        playAudioChunk(msg.audio)
      } else if (msg.type === 'transcript') {
        const role = msg.role === 'user' ? 'user' as const : 'assistant' as const
        const text = msg.text || msg.content || ''
        if (text.trim()) {
          const newMessage: TranscriptMessage = {
            id: generateId(),
            role,
            text: text.trim(),
            timestamp: new Date().toISOString(),
          }
          setMessages(prev => [...prev, newMessage])
          if (role === 'user') {
            setSessionState('processing')
          }
        }
      } else if (msg.type === 'thinking') {
        setSessionState('processing')
      } else if (msg.type === 'clear') {
        setSessionState('listening')
      } else if (msg.type === 'error') {
        setErrorMessage(msg.message || msg.error || 'An error occurred')
        setSessionState('error')
      } else if (msg.type === 'end' || msg.type === 'session_end') {
        endSession()
      }
    } catch {
      // non-JSON message, ignore
    }
  }, [playAudioChunk, endSession])

  // ─── Start Session ───────────────────────────────────────────────────────
  const startSession = useCallback(async () => {
    setSessionState('connecting')
    setErrorMessage('')
    setMessages([])
    setSelectedHistoryId(null)
    nextPlayTimeRef.current = 0

    try {
      // 1. Start voice session
      const res = await fetch(VOICE_SESSION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: AGENT_ID }),
      })

      if (!res.ok) {
        throw new Error(`Session start failed: ${res.status}`)
      }

      const data = await res.json()
      const wsUrl = data?.wsUrl
      const serverSampleRate = data?.audioConfig?.sampleRate ?? 24000
      sampleRateRef.current = serverSampleRate

      if (!wsUrl) {
        throw new Error('No WebSocket URL received from server')
      }

      // 2. Create AudioContext
      const audioCtx = new AudioContext({ sampleRate: serverSampleRate })
      audioContextRef.current = audioCtx

      // Create playback gain node (for speaker mute control)
      const playbackGain = audioCtx.createGain()
      playbackGain.gain.value = isSpeakerOffRef.current ? 0 : 1
      playbackGain.connect(audioCtx.destination)
      playbackGainRef.current = playbackGain

      // 3. Get microphone
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: serverSampleRate,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      mediaStreamRef.current = stream

      // 4. Create ScriptProcessor for mic capture
      const source = audioCtx.createMediaStreamSource(stream)
      const processor = audioCtx.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      // CRITICAL: Silent gain node - do NOT connect processor to destination directly
      const silentGain = audioCtx.createGain()
      silentGain.gain.value = 0
      silentGain.connect(audioCtx.destination)
      silentGainRef.current = silentGain

      source.connect(processor)
      processor.connect(silentGain)

      // 5. Connect WebSocket
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        setSessionState('listening')
        sessionActiveRef.current = true
        const sid = generateId()
        setCurrentSessionId(sid)
        currentSessionIdRef.current = sid
        const now = new Date().toISOString()
        setSessionStartTime(now)
        sessionStartTimeRef.current = now
      }

      ws.onmessage = handleWsMessage

      ws.onerror = () => {
        setErrorMessage('WebSocket connection error')
        setSessionState('error')
      }

      ws.onclose = () => {
        if (sessionActiveRef.current) {
          endSession()
        }
      }

      // 6. Process microphone audio
      processor.onaudioprocess = (e) => {
        if (isMutedRef.current) return
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return

        const inputData = e.inputBuffer.getChannelData(0)
        const int16Data = floatTo16BitPCM(inputData)
        const base64 = int16ToBase64(int16Data)

        wsRef.current.send(JSON.stringify({
          type: 'audio',
          audio: base64,
          sampleRate: sampleRateRef.current,
        }))
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to start session'
      setErrorMessage(errMsg)
      setSessionState('error')
      cleanupSessionResources()
    }
  }, [handleWsMessage, endSession, cleanupSessionResources])

  // ─── Toggle Voice ───────────────────────────────────────────────────────
  const toggleSession = useCallback(() => {
    if (sessionState === 'idle' || sessionState === 'error') {
      startSession()
    } else {
      endSession()
    }
  }, [sessionState, startSession, endSession])

  // ─── History Helpers ─────────────────────────────────────────────────────
  const selectHistory = useCallback((session: ConversationSession) => {
    setSelectedHistoryId(session.id)
    setMessages(Array.isArray(session?.messages) ? session.messages : [])
    setShowHistory(false)
  }, [])

  const deleteHistory = useCallback((sessionId: string) => {
    setHistory(prev => {
      const updated = prev.filter(s => s.id !== sessionId)
      saveHistory(updated)
      return updated
    })
    if (selectedHistoryId === sessionId) {
      setSelectedHistoryId(null)
      setMessages([])
    }
  }, [selectedHistoryId])

  const clearAllHistory = useCallback(() => {
    setHistory([])
    saveHistory([])
    setSelectedHistoryId(null)
  }, [])

  // ─── Knowledge Base Handlers ──────────────────────────────────────────────
  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const validation = validateFile(file)
    if (!validation.valid) {
      setUploadStatus('error')
      setUploadMessage(validation.error || 'Invalid file')
      return
    }

    setUploadStatus('loading')
    setUploadMessage(`Uploading ${file.name}...`)

    try {
      await uploadDocument(RAG_ID, file)
      setUploadStatus('success')
      setUploadMessage(`${file.name} uploaded successfully`)
      await fetchDocuments(RAG_ID)
    } catch (err) {
      setUploadStatus('error')
      setUploadMessage(err instanceof Error ? err.message : 'Upload failed')
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }, [uploadDocument, fetchDocuments])

  const handleCrawlWebsite = useCallback(async () => {
    if (!crawlUrl.trim()) return

    setCrawlStatus('loading')
    setCrawlMessage('Crawling website...')

    try {
      await crawlSite(RAG_ID, crawlUrl.trim())
      setCrawlStatus('success')
      setCrawlMessage('Website crawled successfully')
      setCrawlUrl('')
      await fetchDocuments(RAG_ID)
    } catch (err) {
      setCrawlStatus('error')
      setCrawlMessage(err instanceof Error ? err.message : 'Crawl failed')
    }
  }, [crawlUrl, crawlSite, fetchDocuments])

  const handleDeleteDocuments = useCallback(async (docIds: string[]) => {
    try {
      await removeDocuments(RAG_ID, docIds)
      await fetchDocuments(RAG_ID)
    } catch {
      // error handled by hook
    }
  }, [removeDocuments, fetchDocuments])

  const filteredHistory = historySearch.trim()
    ? history.filter(s =>
        Array.isArray(s?.messages) && s.messages.some(m =>
          (m?.text ?? '').toLowerCase().includes(historySearch.toLowerCase())
        )
      )
    : history

  const isActive = sessionState !== 'idle' && sessionState !== 'error'
  const isViewingHistory = selectedHistoryId !== null && !isActive

  // ─── Render ──────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-screen bg-background text-foreground overflow-hidden">
      {/* ─── Header ──────────────────────────────────────────────────────── */}
      <header className="flex items-center justify-between px-4 md:px-6 py-3 border-b border-border bg-card/50 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-emerald-900/40 border border-emerald-700/30 flex items-center justify-center">
            <FiMic className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-foreground leading-tight">Lyzr Voice Assistant</h1>
            <p className="text-[11px] text-muted-foreground">Powered by Lyzr.ai</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setShowHistory(!showHistory)}
            className={cn(
              "relative h-9 w-9 rounded-lg",
              showHistory && "bg-secondary"
            )}
          >
            <FiClock className="w-4 h-4" />
            {history.length > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-emerald-600 rounded-full text-[9px] font-bold flex items-center justify-center text-white">
                {history.length > 9 ? '9+' : history.length}
              </span>
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setShowSettings(!showSettings)}
            className={cn(
              "h-9 w-9 rounded-lg",
              showSettings && "bg-secondary"
            )}
          >
            <FiSettings className="w-4 h-4" />
          </Button>
        </div>
      </header>

      {/* ─── Main Content ────────────────────────────────────────────────── */}
      <div className="flex flex-1 overflow-hidden relative">
        {/* ─── Conversation Area ───────────────────────────────────────── */}
        <div className="flex-1 flex flex-col">
          {/* ─── Messages ──────────────────────────────────────────────── */}
          <div className="flex-1 overflow-hidden">
            {messages.length === 0 && !isActive ? (
              /* ─── Welcome / Empty State ──────────────────────────── */
              <div className="h-full flex flex-col items-center justify-center px-6">
                <div className="w-20 h-20 rounded-full bg-emerald-900/30 border border-emerald-700/20 flex items-center justify-center mb-6">
                  <FiMic className="w-8 h-8 text-emerald-400/70" />
                </div>
                <h2 className="text-xl font-semibold text-foreground mb-2">
                  {isViewingHistory ? 'Viewing Past Conversation' : 'Talk to Lyzr AI'}
                </h2>
                <p className="text-sm text-muted-foreground text-center max-w-sm mb-8">
                  {isViewingHistory
                    ? 'Select a different conversation from history or start a new one.'
                    : 'Tap the microphone button below to start a voice conversation about Lyzr.ai products, platform, and services. Your conversation will be transcribed in real-time.'
                  }
                </p>
                {!isViewingHistory && (
                  <div className="flex flex-wrap justify-center gap-2">
                    <Badge variant="secondary" className="text-xs px-3 py-1">
                      <FiMic className="w-3 h-3 mr-1.5" />
                      Real-time transcription
                    </Badge>
                    <Badge variant="secondary" className="text-xs px-3 py-1">
                      <FiMessageCircle className="w-3 h-3 mr-1.5" />
                      Natural conversation
                    </Badge>
                    <Badge variant="secondary" className="text-xs px-3 py-1">
                      <FiClock className="w-3 h-3 mr-1.5" />
                      Saved history
                    </Badge>
                  </div>
                )}
              </div>
            ) : (
              /* ─── Transcript Messages ────────────────────────────── */
              <div ref={scrollRef} className="h-full overflow-y-auto">
                <div className="max-w-2xl mx-auto px-4 py-4 space-y-3">
                  {isViewingHistory && (
                    <div className="flex items-center justify-center mb-4">
                      <Badge variant="secondary" className="text-xs">
                        <FiClock className="w-3 h-3 mr-1.5" />
                        Past conversation
                      </Badge>
                    </div>
                  )}
                  {Array.isArray(messages) && messages.map((msg) => (
                    <TranscriptBubble key={msg.id} message={msg} />
                  ))}
                  {sessionState === 'processing' && (
                    <div className="flex justify-start">
                      <div className="bg-card border border-border rounded-2xl px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" style={{ animationDelay: '0.15s' }} />
                          <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" style={{ animationDelay: '0.3s' }} />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ─── Error Message ─────────────────────────────────────────── */}
          {errorMessage && (
            <div className="mx-4 mb-2">
              <div className="max-w-2xl mx-auto bg-red-950/40 border border-red-800/40 rounded-lg px-4 py-2 flex items-center justify-between">
                <p className="text-sm text-red-400">{errorMessage}</p>
                <button
                  onClick={() => setErrorMessage('')}
                  className="p-1 hover:bg-red-900/30 rounded"
                >
                  <FiX className="w-3.5 h-3.5 text-red-400" />
                </button>
              </div>
            </div>
          )}

          {/* ─── Controls Footer ───────────────────────────────────────── */}
          <div className="shrink-0 border-t border-border bg-card/30 backdrop-blur-sm py-4 md:py-6">
            <div className="max-w-2xl mx-auto px-4">
              {/* Status */}
              <div className="flex justify-center mb-4">
                <StatusIndicator state={sessionState} />
              </div>

              {/* Voice controls */}
              <div className="flex items-center justify-center gap-4">
                {/* Mute button - only during active session */}
                {isActive && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setIsMuted(!isMuted)}
                    className={cn(
                      "h-10 w-10 rounded-full transition-all duration-200",
                      isMuted ? "bg-red-900/30 text-red-400 hover:bg-red-900/40" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {isMuted ? <FiMicOff className="w-4 h-4" /> : <FiMic className="w-4 h-4" />}
                  </Button>
                )}

                {/* Main voice button */}
                <button
                  onClick={toggleSession}
                  disabled={sessionState === 'connecting'}
                  className={cn(
                    "relative w-16 h-16 md:w-20 md:h-20 rounded-full flex items-center justify-center transition-all duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isActive
                      ? "bg-emerald-600 text-white shadow-lg shadow-emerald-600/30 hover:bg-emerald-500"
                      : sessionState === 'connecting'
                        ? "bg-emerald-800/50 text-emerald-300 cursor-wait"
                        : sessionState === 'error'
                          ? "bg-card border-2 border-red-700/40 text-red-400 hover:border-red-600/60"
                          : "bg-card border-2 border-emerald-700/40 text-emerald-400 hover:border-emerald-500/60 hover:shadow-lg hover:shadow-emerald-900/20"
                  )}
                >
                  {/* Pulse ring when listening */}
                  {sessionState === 'listening' && (
                    <>
                      <span
                        className="absolute inset-0 rounded-full bg-emerald-400/20"
                        style={{ animation: 'pulse-ring 2s ease-in-out infinite' }}
                      />
                      <span
                        className="absolute inset-0 rounded-full bg-emerald-400/10"
                        style={{ animation: 'pulse-ring 2s ease-in-out 0.5s infinite' }}
                      />
                    </>
                  )}
                  {/* Speaking pulse */}
                  {sessionState === 'speaking' && (
                    <span
                      className="absolute inset-0 rounded-full bg-emerald-400/15"
                      style={{ animation: 'pulse-ring 1.5s ease-in-out infinite' }}
                    />
                  )}

                  {/* Icon */}
                  <span className="relative z-10">
                    {isActive ? (
                      <FiPhoneOff className="w-6 h-6 md:w-7 md:h-7" />
                    ) : sessionState === 'connecting' ? (
                      <div className="w-6 h-6 md:w-7 md:h-7 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <FiPhone className="w-6 h-6 md:w-7 md:h-7" />
                    )}
                  </span>
                </button>

                {/* Speaker button - only during active session */}
                {isActive && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setIsSpeakerOff(!isSpeakerOff)}
                    className={cn(
                      "h-10 w-10 rounded-full transition-all duration-200",
                      isSpeakerOff ? "bg-red-900/30 text-red-400 hover:bg-red-900/40" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {isSpeakerOff ? <FiVolumeX className="w-4 h-4" /> : <FiVolume2 className="w-4 h-4" />}
                  </Button>
                )}
              </div>

              {/* End conversation button */}
              {isActive && (
                <div className="flex justify-center mt-4">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={endSession}
                    className="text-xs border-border/60 text-muted-foreground hover:text-foreground hover:border-border"
                  >
                    <FiStopCircle className="w-3.5 h-3.5 mr-1.5" />
                    End Conversation
                  </Button>
                </div>
              )}

              {/* Back to live button when viewing history */}
              {isViewingHistory && !isActive && (
                <div className="flex justify-center mt-4">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSelectedHistoryId(null)
                      setMessages([])
                    }}
                    className="text-xs border-emerald-700/30 text-emerald-400 hover:bg-emerald-900/20"
                  >
                    <FiX className="w-3.5 h-3.5 mr-1.5" />
                    Close History View
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ─── History Sidebar ──────────────────────────────────────────── */}
        {showHistory && (
          <>
            {/* Backdrop */}
            <div
              className="fixed inset-0 bg-black/40 z-40 md:hidden"
              onClick={() => setShowHistory(false)}
            />
            {/* Sidebar */}
            <div
              className="fixed right-0 top-0 bottom-0 w-full sm:w-96 z-50 bg-background border-l border-border flex flex-col"
              style={{ animation: 'slide-in-right 0.25s ease-out forwards' }}
            >
              {/* Sidebar header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
                <div className="flex items-center gap-2">
                  <FiClock className="w-4 h-4 text-muted-foreground" />
                  <h2 className="text-sm font-semibold">Conversation History</h2>
                </div>
                <div className="flex items-center gap-1">
                  {history.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={clearAllHistory}
                      className="text-xs text-muted-foreground hover:text-red-400 h-8 px-2"
                    >
                      <FiTrash2 className="w-3.5 h-3.5 mr-1" />
                      Clear all
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setShowHistory(false)}
                    className="h-8 w-8 rounded-lg"
                  >
                    <FiX className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              {/* Search */}
              <div className="px-4 py-2 border-b border-border shrink-0">
                <div className="relative">
                  <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                  <Input
                    placeholder="Search conversations..."
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    className="pl-9 h-8 text-sm bg-secondary/50 border-border/50"
                  />
                </div>
              </div>

              {/* Sessions list */}
              <ScrollArea className="flex-1">
                <div className="p-3 space-y-2">
                  {filteredHistory.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <FiMessageCircle className="w-8 h-8 text-muted-foreground/30 mb-3" />
                      <p className="text-sm text-muted-foreground">
                        {historySearch ? 'No matching conversations' : 'No conversations yet'}
                      </p>
                      <p className="text-xs text-muted-foreground/60 mt-1">
                        {historySearch ? 'Try a different search term' : 'Start talking to create your first conversation'}
                      </p>
                    </div>
                  ) : (
                    filteredHistory.map(session => (
                      <SessionCard
                        key={session.id}
                        session={session}
                        isSelected={selectedHistoryId === session.id}
                        onSelect={() => selectHistory(session)}
                        onDelete={(e) => {
                          e.stopPropagation()
                          deleteHistory(session.id)
                        }}
                      />
                    ))
                  )}
                </div>
              </ScrollArea>
            </div>
          </>
        )}

        {/* ─── Settings / Knowledge Base Panel ────────────────────────────── */}
        {showSettings && (
          <>
            {/* Backdrop */}
            <div
              className="fixed inset-0 bg-black/40 z-40 md:hidden"
              onClick={() => setShowSettings(false)}
            />
            {/* Panel */}
            <div
              className="fixed right-0 top-0 bottom-0 w-full sm:w-96 z-50 bg-background border-l border-border flex flex-col"
              style={{ animation: 'slide-in-right 0.25s ease-out forwards' }}
            >
              {/* Panel header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
                <div className="flex items-center gap-2">
                  <FiSettings className="w-4 h-4 text-muted-foreground" />
                  <h2 className="text-sm font-semibold">Knowledge Base</h2>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setShowSettings(false)}
                  className="h-8 w-8 rounded-lg"
                >
                  <FiX className="w-4 h-4" />
                </Button>
              </div>

              <ScrollArea className="flex-1">
                <div className="p-4 space-y-6">
                  {/* ─── Upload Document ──────────────────────────────── */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Upload Document</h3>
                    <div
                      className="border-2 border-dashed border-border/60 rounded-lg p-6 text-center cursor-pointer hover:border-emerald-700/40 transition-colors"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <FiUpload className="w-6 h-6 text-muted-foreground/50 mx-auto mb-2" />
                      <p className="text-sm text-muted-foreground">Click to upload a file</p>
                      <p className="text-[11px] text-muted-foreground/50 mt-1">PDF, TXT, DOC, DOCX (max 10MB)</p>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      accept=".pdf,.txt,.doc,.docx"
                      onChange={handleFileUpload}
                    />
                    {uploadStatus !== 'idle' && (
                      <div className={cn(
                        "flex items-center gap-2 text-xs px-3 py-2 rounded-lg",
                        uploadStatus === 'loading' && "bg-emerald-900/20 text-emerald-400",
                        uploadStatus === 'success' && "bg-emerald-900/20 text-emerald-400",
                        uploadStatus === 'error' && "bg-red-950/30 text-red-400"
                      )}>
                        {uploadStatus === 'loading' && <div className="w-3 h-3 border border-emerald-400 border-t-transparent rounded-full animate-spin" />}
                        {uploadStatus === 'success' && <FiCheckCircle className="w-3 h-3" />}
                        {uploadStatus === 'error' && <FiAlertCircle className="w-3 h-3" />}
                        <span>{uploadMessage}</span>
                      </div>
                    )}
                  </div>

                  <Separator className="bg-border/50" />

                  {/* ─── Crawl Website ────────────────────────────────── */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Crawl Website</h3>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <FiGlobe className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                        <Input
                          placeholder="https://example.com"
                          value={crawlUrl}
                          onChange={(e) => setCrawlUrl(e.target.value)}
                          className="pl-9 h-9 text-sm bg-secondary/50 border-border/50"
                          onKeyDown={(e) => e.key === 'Enter' && handleCrawlWebsite()}
                        />
                      </div>
                      <Button
                        size="sm"
                        onClick={handleCrawlWebsite}
                        disabled={crawlStatus === 'loading' || !crawlUrl.trim()}
                        className="h-9 px-3 bg-emerald-700 hover:bg-emerald-600 text-white"
                      >
                        {crawlStatus === 'loading' ? (
                          <div className="w-3.5 h-3.5 border border-white border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <FiGlobe className="w-3.5 h-3.5" />
                        )}
                      </Button>
                    </div>
                    {crawlStatus !== 'idle' && (
                      <div className={cn(
                        "flex items-center gap-2 text-xs px-3 py-2 rounded-lg",
                        crawlStatus === 'loading' && "bg-emerald-900/20 text-emerald-400",
                        crawlStatus === 'success' && "bg-emerald-900/20 text-emerald-400",
                        crawlStatus === 'error' && "bg-red-950/30 text-red-400"
                      )}>
                        {crawlStatus === 'loading' && <div className="w-3 h-3 border border-emerald-400 border-t-transparent rounded-full animate-spin" />}
                        {crawlStatus === 'success' && <FiCheckCircle className="w-3 h-3" />}
                        {crawlStatus === 'error' && <FiAlertCircle className="w-3 h-3" />}
                        <span>{crawlMessage}</span>
                      </div>
                    )}
                  </div>

                  <Separator className="bg-border/50" />

                  {/* ─── Documents List ───────────────────────────────── */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Documents</h3>
                      {kbLoading && (
                        <div className="w-3 h-3 border border-emerald-400 border-t-transparent rounded-full animate-spin" />
                      )}
                    </div>
                    {kbError && (
                      <p className="text-xs text-red-400">{kbError}</p>
                    )}
                    {Array.isArray(documents) && documents.length > 0 ? (
                      <div className="space-y-2">
                        {documents.map((doc) => (
                          <div
                            key={doc.id || doc.name}
                            className="flex items-center justify-between p-2.5 rounded-lg bg-card/50 border border-border/50 group"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <FiFile className="w-3.5 h-3.5 text-emerald-400/60 shrink-0" />
                              <span className="text-sm text-foreground truncate">{doc.name || 'Untitled'}</span>
                            </div>
                            <button
                              onClick={() => handleDeleteDocuments([doc.id])}
                              className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/20 transition-opacity shrink-0"
                              aria-label="Delete document"
                            >
                              <FiTrash2 className="w-3 h-3 text-muted-foreground hover:text-destructive" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : !kbLoading ? (
                      <div className="text-center py-6">
                        <FiFile className="w-6 h-6 text-muted-foreground/30 mx-auto mb-2" />
                        <p className="text-xs text-muted-foreground">No documents yet</p>
                        <p className="text-[11px] text-muted-foreground/50 mt-0.5">Upload files or crawl a website to add knowledge</p>
                      </div>
                    ) : null}
                  </div>
                </div>
              </ScrollArea>
            </div>
          </>
        )}
      </div>

      {/* ─── Agent Info Footer ───────────────────────────────────────────── */}
      <div className="shrink-0 border-t border-border bg-card/30 px-4 py-2">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className={cn(
              "w-1.5 h-1.5 rounded-full",
              isActive ? "bg-emerald-400" : "bg-muted-foreground/40"
            )} />
            <span className="text-[11px] text-muted-foreground">
              Lyzr Voice Assistant
            </span>
            <span className="text-[10px] text-muted-foreground/40 font-mono">
              {AGENT_ID.substring(0, 8)}...
            </span>
          </div>
          <Badge
            variant={isActive ? "default" : "secondary"}
            className={cn(
              "text-[10px] h-5 px-2",
              isActive && "bg-emerald-600/20 text-emerald-400 border border-emerald-700/30 hover:bg-emerald-600/20"
            )}
          >
            {isActive ? 'Active' : 'Standby'}
          </Badge>
        </div>
      </div>
    </div>
  )
}

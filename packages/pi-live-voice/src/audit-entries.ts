/** Session entry for display-only text delivered across the voice/Pi boundary. */
export const VOICE_COMMUNICATION_ENTRY_TYPE = "codex-voice-communication";

/** Expanded Task for Pi data. Both fields are absent from older entries. */
export interface VoiceDelegationAudit {
	agentInput?: string;
	originalDelegation?: string;
}

/** Startup preview and submitted text, including context carried across refreshes. */
export interface VoiceContextDetails {
	summary?: string;
	input?: string;
}

/** Submitted text stored in the transcript without creating another model message. */
export interface VoiceCommunicationDetails {
	recipient: "codex-live" | "pi";
	content: string;
}

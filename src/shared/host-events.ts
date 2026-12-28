/** Event names used by card scripts, and the engine phase each one belongs to. */

export const TAVERN_EVENTS: Record<string, string> = {
  APP_READY: 'app_ready', MESSAGE_SWIPED: 'message_swiped', MESSAGE_SENT: 'message_sent', MESSAGE_RECEIVED: 'message_received', MESSAGE_EDITED: 'message_edited',
  MESSAGE_DELETED: 'message_deleted', MESSAGE_UPDATED: 'message_updated', MESSAGE_SWIPE_DELETED: 'message_swipe_deleted', MORE_MESSAGES_LOADED: 'more_messages_loaded',
  IMPERSONATE_READY: 'impersonate_ready', CHAT_CHANGED: 'chat_id_changed', CHAT_LOADED: 'chatLoaded', GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', GENERATION_STARTED: 'generation_started',
  GENERATION_STOPPED: 'generation_stopped', GENERATION_ENDED: 'generation_ended', EXTENSIONS_FIRST_LOAD: 'extensions_first_load', SETTINGS_LOADED: 'settings_loaded',
  SETTINGS_UPDATED: 'settings_updated', OAI_PRESET_CHANGED_BEFORE: 'oai_preset_changed_before', OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after', WORLDINFO_SETTINGS_UPDATED: 'worldinfo_settings_updated',
  WORLDINFO_UPDATED: 'worldinfo_updated', CHARACTER_EDITED: 'character_edited', CHARACTER_PAGE_LOADED: 'character_page_loaded', USER_MESSAGE_RENDERED: 'user_message_rendered',
  CHARACTER_MESSAGE_RENDERED: 'character_message_rendered', FORCE_SET_BACKGROUND: 'force_set_background', CHAT_DELETED: 'chat_deleted', CHAT_CREATED: 'chat_created',
  GENERATE_BEFORE_COMBINE_PROMPTS: 'generate_before_combine_prompts', GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts', GENERATE_AFTER_DATA: 'generate_after_data',
  WORLD_INFO_ACTIVATED: 'world_info_activated', CHAT_COMPLETION_SETTINGS_READY: 'chat_completion_settings_ready', CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  CHARACTER_FIRST_MESSAGE_SELECTED: 'character_first_message_selected', CHARACTER_DELETED: 'characterDeleted', STREAM_TOKEN_RECEIVED: 'stream_token_received',
  SMOOTH_STREAM_TOKEN_RECEIVED: 'stream_token_received', WORLDINFO_FORCE_ACTIVATE: 'worldinfo_force_activate', WORLDINFO_ENTRIES_LOADED: 'worldinfo_entries_loaded',
  WORLDINFO_SCAN_DONE: 'worldinfo_scan_done', PERSONA_CHANGED: 'persona_changed', TOOL_CALLS_PERFORMED: 'tool_calls_performed', PRESET_CHANGED: 'preset_changed', IMAGE_SWIPED: 'image_swiped',
};

export const IFRAME_EVENTS: Record<string, string> = {
  MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started', MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended', GENERATION_REQUESTED: 'js_generation_requested',
  GENERATION_STARTED: 'js_generation_started', STREAM_TOKEN_RECEIVED_FULLY: 'js_stream_token_received_fully', STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'js_stream_token_received_incrementally', GENERATION_ENDED: 'js_generation_ended',
};

export const MVU_EVENTS = {
  VARIABLE_INITIALIZED: 'mag_variable_initialized', VARIABLE_UPDATE_STARTED: 'mag_variable_update_started', COMMAND_PARSED: 'mag_command_parsed',
  VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended', BEFORE_MESSAGE_UPDATE: 'mag_before_message_update', SINGLE_VARIABLE_UPDATED: 'mag_variable_updated',
} as const;
/** Older framework builds shipped this spelling; cards in the wild listen for either. */
export const LEGACY_INITIALIZED = 'mag_variable_initiailized';

export type Phase = 'open' | 'prepare' | 'commit' | 'button';

const OPEN = ['chat_id_changed', 'chatLoaded', 'app_ready', 'chat_created', 'character_first_message_selected', MVU_EVENTS.VARIABLE_INITIALIZED, LEGACY_INITIALIZED];
const PREPARE = [
  'message_sent', 'generation_started', 'GENERATION_AFTER_COMMANDS', 'worldinfo_entries_loaded', 'worldinfo_force_activate', 'world_info_activated', 'worldinfo_scan_done', 'prompt_template_prepare',
  'generate_before_combine_prompts', 'generate_after_combine_prompts', 'generate_after_data', 'chat_completion_prompt_ready', 'chat_completion_settings_ready',
];
const COMMIT = ['message_received', 'generation_ended', 'mag_variable_update_started', 'mag_command_parsed', 'mag_variable_update_ended', 'mag_before_message_update', 'mag_variable_updated'];
/** Events that only exist to repaint a chat page or to follow host settings. */
const PAGE = [
  'message_swiped', 'message_edited', 'message_updated', 'message_deleted', 'message_swipe_deleted', 'more_messages_loaded', 'user_message_rendered', 'character_message_rendered', 'stream_token_received',
  'js_stream_token_received_fully', 'js_stream_token_received_incrementally', 'js_generation_requested', 'js_generation_started', 'js_generation_ended', 'message_iframe_render_started', 'message_iframe_render_ended',
  'settings_loaded', 'settings_updated', 'oai_preset_changed_before', 'oai_preset_changed_after', 'worldinfo_settings_updated', 'worldinfo_updated', 'character_edited', 'character_page_loaded', 'force_set_background',
  'image_swiped', 'impersonate_ready', 'generation_stopped', 'extensions_first_load', 'persona_changed', 'preset_changed', 'chat_deleted', 'characterDeleted', 'tool_calls_performed',
];
const PHASES = new Map<string, Phase | 'page'>([
  ...OPEN.map((name) => [name, 'open'] as const), ...PREPARE.map((name) => [name, 'prepare'] as const), ...COMMIT.map((name) => [name, 'commit'] as const), ...PAGE.map((name) => [name, 'page'] as const),
]);

/** `null` for names the host does not define: they are private signals between card scripts. */
export function phaseOf(event: string): Phase | 'page' | null {
  if (event.startsWith('button:')) return 'button';
  return PHASES.get(event) ?? null;
}

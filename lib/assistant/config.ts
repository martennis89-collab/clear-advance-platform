/**
 * An assistant row, and the part of it a browser is allowed to see.
 *
 * `config` is presentation: greeting, colours, which form fields exist. It is
 * never a source of facts - a price typed into a greeting would bypass the
 * approval that knowledge entries go through, so the model is not shown any of
 * this except the clinic's display name.
 */

export type AssistantLocale = 'bg' | 'en'
export type FieldRule = 'required' | 'optional' | 'hidden'

export interface AssistantRow {
  id: string
  organization_id: string
  service: string
  public_id: string
  enabled: boolean
  allowed_origins: string[]
  locale: AssistantLocale
  config: Record<string, unknown>
  model: string | null
  max_sessions_per_day: number
  max_messages_per_session: number
  max_tokens_per_day: number
}

export interface AssistantSessionRow {
  id: string
  organization_id: string
  assistant_id: string
  mode: 'public' | 'preview'
  expires_at: string
  message_count: number
  signals: Record<string, unknown>
  lead_id: string | null
}

export interface PublicAssistantConfig {
  clinic_name: string
  service_label: string
  locale: AssistantLocale
  greeting: string
  suggestions: string[]
  notice: string
  notice_version: string
  privacy_url: string | null
  launcher_label: string
  placeholder: string
  cta_label: string
  form: {
    title: string
    email: FieldRule
    city: FieldRule
    consent_label: string
    submit_label: string
    success: string
  }
  brand: {
    primary: string
    on_primary: string
    surface: string
    text: string
    muted: string
    radius: string
    font: string | null
  }
  max_message_chars: number
}

/** Longest message a visitor may send. A question, not an essay or a prompt. */
export const MAX_MESSAGE_CHARS = 800

const COLOR = /^#[0-9a-fA-F]{3,8}$/

function text(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, max) : fallback
}

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && COLOR.test(value) ? value : fallback
}

function rule(value: unknown, fallback: FieldRule): FieldRule {
  return value === 'required' || value === 'optional' || value === 'hidden' ? value : fallback
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const DEFAULTS = {
  bg: {
    greeting:
      'Здравейте! Аз съм виртуалният AI асистент на {clinic}.\n\nМога да Ви помогна с информация за {service} и как да заявите консултация.\n\nКакво бихте искали да знаете?',
    notice:
      'Разговаряте с AI асистент, не с лекар. Отговорите са обща информация, а не диагноза. Моля, не споделяйте чувствителни медицински данни. Съобщенията се обработват автоматично, за да получите отговор, и разговорът се съхранява до 30 дни, за да проверяваме и подобряваме отговорите.',
    launcher: 'Попитайте асистента',
    placeholder: 'Напишете въпроса си…',
    cta: 'Заявете консултация',
    formTitle: 'Заявка за консултация',
    consent: 'Съгласен/съгласна съм данните ми да бъдат обработени, за да се свържат с мен по това запитване.',
    submit: 'Изпратете заявката',
    success: 'Получихме заявката Ви. Екипът на клиниката ще се свърже с Вас.',
  },
  en: {
    greeting:
      'Hello! I am the virtual AI assistant of {clinic}.\n\nI can help with information about {service} and how to request a consultation.\n\nWhat would you like to know?',
    notice:
      'You are chatting with an AI assistant, not a dentist. Answers are general information, not a diagnosis. Please do not share sensitive medical details. Messages are processed automatically to answer you, and the conversation is kept for up to 30 days so that the answers can be checked and improved.',
    launcher: 'Ask the assistant',
    placeholder: 'Type your question…',
    cta: 'Request a consultation',
    formTitle: 'Consultation request',
    consent: 'I agree to my details being processed so the clinic can contact me about this enquiry.',
    submit: 'Send request',
    success: 'We have received your request. The clinic team will contact you.',
  },
} as const

/**
 * Everything the widget needs to draw itself. Safe to hand to any browser:
 * no ids beyond the public one, no limits an attacker could plan around, and
 * no knowledge.
 */
export function publicConfig(assistant: AssistantRow, organizationName: string): PublicAssistantConfig {
  const config = object(assistant.config)
  const form = object(config.form)
  const brand = object(config.brand)
  const locale = assistant.locale
  const d = DEFAULTS[locale]
  const clinic = text(config.clinic_name, organizationName, 80)
  const service = text(config.service_label, assistant.service, 60)
  const fill = (s: string) => s.replaceAll('{clinic}', clinic).replaceAll('{service}', service)

  const suggestions = Array.isArray(config.suggestions)
    ? config.suggestions
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .slice(0, 6)
        .map((s) => s.trim().slice(0, 80))
    : []

  return {
    clinic_name: clinic,
    service_label: service,
    locale,
    greeting: fill(text(config.greeting, d.greeting, 600)),
    suggestions,
    notice: fill(text(config.notice, d.notice, 600)),
    notice_version: text(config.notice_version, 'default-1', 40),
    privacy_url:
      typeof config.privacy_url === 'string' && /^https:\/\//.test(config.privacy_url)
        ? config.privacy_url.slice(0, 300)
        : null,
    launcher_label: text(config.launcher_label, d.launcher, 40),
    placeholder: text(config.placeholder, d.placeholder, 60),
    cta_label: text(config.cta_label, d.cta, 40),
    form: {
      title: text(form.title, d.formTitle, 60),
      email: rule(form.email, 'optional'),
      city: rule(form.city, 'hidden'),
      consent_label: fill(text(form.consent_label, d.consent, 400)),
      submit_label: text(form.submit_label, d.submit, 40),
      success: fill(text(form.success, d.success, 300)),
    },
    brand: {
      primary: color(brand.primary, '#1f3a5f'),
      on_primary: color(brand.on_primary, '#ffffff'),
      surface: color(brand.surface, '#ffffff'),
      text: color(brand.text, '#1b1c1a'),
      muted: color(brand.muted, '#6b6d68'),
      radius: typeof brand.radius === 'string' && /^\d{1,2}px$/.test(brand.radius) ? brand.radius : '16px',
      font:
        typeof brand.font === 'string' && /^[A-Za-z0-9 ,'"-]{1,120}$/.test(brand.font) ? brand.font : null,
    },
    max_message_chars: MAX_MESSAGE_CHARS,
  }
}

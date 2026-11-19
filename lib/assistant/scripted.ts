import { GAP_REPLY, URGENT_REPLY } from '@/lib/assistant/guard'
import { stems } from '@/lib/assistant/knowledge'
import type {
  AssistantProvider,
  ProviderSummary,
  ProviderTurn,
  TurnRequest,
} from '@/lib/assistant/provider'

/**
 * A provider with no model in it.
 *
 * It answers by finding the knowledge entry that shares the most words with
 * the question and returning that entry's text, and it reads signals with a
 * handful of keyword rules. It exists so the whole path - widget, session,
 * budgets, knowledge, lead - can be exercised by tests and by an operator on a
 * laptop without an API key and without sending anything to anyone.
 *
 * It is not a product feature and it is not a fallback. `providerFromEnv`
 * refuses to hand it out in production: a visitor must never be answered by
 * keyword matching.
 */

interface Entry {
  title: string
  tag: string
  body: string
}

function knowledgeFrom(system: string): Entry[] {
  const section = system.split('\nKNOWLEDGE\n')[1] ?? ''
  const entries: Entry[] = []
  for (const block of section.split(/\n(?=### )/)) {
    const match = /^### (.+?) \[(.+?)\]\n([\s\S]+)$/.exec(block.trim())
    if (match) entries.push({ title: match[1], tag: match[2], body: match[3].trim() })
  }
  return entries
}

const has = (text: string, pattern: RegExp) => pattern.test(text)

function readSignals(text: string): Record<string, string> {
  const t = text.toLowerCase()
  const s: Record<string, string> = {}
  if (has(t, /дете|детето|син|дъщер|child|kid/)) s.patient = 'child'
  else if (has(t, /тийн|teen/)) s.patient = 'teen'
  if (has(t, /крив|струпан|нагъчкан|crooked|crowd/)) s.main_concern = 'crowding'
  else if (has(t, /разстояни|раздалечен|дупк|gap|spac/)) s.main_concern = 'spacing'
  else if (has(t, /захапк|bite/)) s.main_concern = 'bite'
  else if (has(t, /разместиха|върнаха|relaps/)) s.main_concern = 'relapse'
  if (has(t, /не искам.*брекет|брекет.*не искам|незабележ|дискрет|прозрач|invisible|discreet/)) s.motivation = 'discretion'
  else if (has(t, /сватб|абитуриент|събитие|wedding|event/)) s.motivation = 'event'
  else if (has(t, /от години|отдавна|years/)) s.motivation = 'long_standing'
  else if (has(t, /увереност|срам|confiden/)) s.motivation = 'confidence'
  if (has(t, /само (проучвам|разглеждам|питам)|just (looking|research)/)) s.readiness = 'researching'
  if (has(t, /възможно най-скоро|веднага|скоро|asap|soon/)) s.timeline = 'asap'
  else if (has(t, /след няколко месеца|следващите месеци|few months/)) s.timeline = 'few_months'
  if (has(t, /цена|струва|колко е|price|cost/)) s.price_interest = 'yes'
  if (has(t, /вноск|разсроч|изплащан|instal|financ/)) s.financing_interest = 'yes'
  if (has(t, /от софия|в софия|in sofia/)) s.location = 'in_city'
  return s
}

/** Words that appear in almost every question and so say nothing about it. */
const FILLER = new Set(['колк', 'лече', 'какв', 'какъ', 'invi', 'може', 'мога', 'иска', 'това', 'моля', 'имам', 'zdra', 'здра'])
/** The few everyday phrasings a visitor uses for a topic the entries name differently. */
const SAME_AS: Record<string, string> = {
  стру: 'цена', pric: 'цена', cost: 'цена',
  плат: 'плащ', изпл: 'плащ', разс: 'внос', inst: 'внос',
  дете: 'деца', дъще: 'деца', синъ: 'деца', chil: 'деца',
  трае: 'прод', врем: 'прод', long: 'прод',
  боли: 'диск', болк: 'диск',
}

const URGENT = /силна болка|много ме боли|оток|подут|травма|счупи|кърви|температура|severe pain|swelling|bleeding/i
const CONSULT =
  /консултация|запиша|запазя|час\b|обадите|обади ми|обадят|преглед|да започна|book|appointment|call me|consultation/i
const PERSONAL = /за мен|подходящ|моите зъби|моя случай|for me|my teeth|suitable/i

export class ScriptedProvider implements AssistantProvider {
  readonly name = 'scripted'

  async turn(request: TurnRequest): Promise<ProviderTurn> {
    const message = request.messages.at(-1)?.content ?? ''
    const locale = /[а-я]/i.test(message) || !/[a-z]/i.test(message) ? 'bg' : 'en'
    const conversation = request.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .join(' ')
    const signals = readSignals(conversation)
    const base = { signals, tokensIn: 0, tokensOut: 0 }

    if (URGENT.test(message)) {
      return { ...base, reply: URGENT_REPLY[locale], intent: 'urgent', offer_consultation: false, knowledge_gap: false }
    }
    if (CONSULT.test(message) && !/как протича|what happens/i.test(message)) {
      return {
        ...base,
        signals: { ...signals, readiness: 'wants_consultation' },
        reply:
          locale === 'bg'
            ? 'Разбира се. Оставете данните си във формата по-долу и екипът на клиниката ще се свърже с Вас.'
            : 'Of course. Leave your details in the form below and the clinic team will contact you.',
        intent: 'consultation_request',
        offer_consultation: true,
        knowledge_gap: false,
      }
    }

    const query = new Set<string>()
    for (const stem of stems(message)) {
      if (FILLER.has(stem)) continue
      query.add(SAME_AS[stem] ?? stem)
    }
    let best: Entry | null = null
    let bestScore = 0
    for (const entry of knowledgeFrom(request.system)) {
      let score = 0
      for (const stem of new Set(stems(`${entry.title} ${entry.tag}`))) if (query.has(stem)) score += 3
      for (const stem of new Set(stems(entry.body))) if (query.has(stem)) score += 1
      // On a tie, what the clinic says about itself beats general education.
      if (score > 0 && !entry.tag.startsWith('clinical')) score += 1
      if (score > bestScore) {
        best = entry
        bestScore = score
      }
    }

    if (!best || bestScore < 3) {
      return { ...base, reply: GAP_REPLY[locale], intent: 'question', offer_consultation: true, knowledge_gap: true }
    }
    const personal = PERSONAL.test(message)
    return {
      ...base,
      reply:
        best.body +
        (personal
          ? locale === 'bg'
            ? '\n\nДали е подходящо за Вас се установява след преглед. Ако желаете, мога да Ви помогна да заявите консултация.'
            : '\n\nWhether it suits you is established at an examination. If you like, I can help you request a consultation.'
          : ''),
      intent: 'question',
      offer_consultation: personal,
      knowledge_gap: false,
    }
  }

  async summarise(): Promise<ProviderSummary> {
    // Signals already carry everything this provider "understood"; the caller
    // falls back to the signal-built summary when this is empty.
    return { summary: '', tokensIn: 0, tokensOut: 0 }
  }
}

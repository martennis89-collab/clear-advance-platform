/*
 * Clear Advance chat assistant - embeddable widget.
 *
 *   <script src="https://<platform>/assistant/widget.js"
 *           data-assistant="ca_as_..." defer></script>
 *
 * Optional, for a page that already has something fixed along its bottom edge
 * (a sticky button, a cookie bar): data-bottom="24" lifts the chat button that
 * many pixels from the bottom at every width, data-bottom-mobile="76" only on
 * narrow screens.
 *
 * A page can also make room from its own CSS instead of moving the button.
 * Once the button exists, <html> carries data-ca-assistant="ready":
 *
 *   html[data-ca-assistant] .sticky-cta { right: 84px }
 *
 * and, on :root or any ancestor of <body>, `--ca-assistant-label: none` shows
 * the icon without its label at widths where the label is otherwise visible
 * (the name stays for screen readers).
 *
 * One script tag, no build step, no framework, no secret. It works on a static
 * page because everything it is allowed to do is decided by the platform: the
 * id above only says WHICH assistant, and the platform answers only for pages
 * on that assistant's allow-list, through short-lived signed sessions.
 *
 * Text only, on purpose: no microphone, no audio, no speech.
 *
 * Nothing is persisted in the browser. The conversation lives in this script's
 * memory and is gone when the tab closes; no cookie and no localStorage entry
 * is written. The platform keeps its own record of the conversation for 30 days
 * (the notice the visitor accepts says so); that is the server's doing, not
 * this script's.
 *
 * The host page may define, before or after this script loads:
 *
 *   window.ClearAdvanceAssistant = {
 *     // The page's own attribution, exactly as its form would send it.
 *     getAttribution: () => ({ first_touch, last_touch, landing_page, referrer, fbp, fbc }),
 *     // The visitor's answer to the page's cookie banner (advertising).
 *     getMarketingConsent: () => true | false,
 *     // Funnel events. No names, no message text, no health details - ever.
 *     onEvent: (name, detail) => {},
 *   }
 *
 * On a successful enquiry `onEvent('lead_submitted', { event_id })` fires. A
 * page with a consented Meta pixel passes that id as the pixel's eventID, so
 * the browser event and the platform's server event count once.
 */
(function () {
  'use strict'
  if (window.__clearAdvanceAssistantLoaded) return
  window.__clearAdvanceAssistantLoaded = true

  // A framework may insert this tag itself, in which case there is no
  // currentScript to read; find the tag by its own attributes instead.
  var script = document.currentScript || document.querySelector('script[data-assistant],script[data-preview-endpoint]')
  if (!script) return
  var assistantId = script.getAttribute('data-assistant') || ''
  var previewEndpoint = script.getAttribute('data-preview-endpoint')
  var px = function (name) {
    var value = parseInt(script.getAttribute(name) || '', 10)
    return value >= 0 && value <= 400 ? value : null
  }
  var bottom = px('data-bottom')
  var bottomMobile = px('data-bottom-mobile')
  var apiBase = (script.getAttribute('data-api') || new URL(script.src, location.href).origin).replace(/\/$/, '')
  var API = apiBase + '/api/v1/assistant'

  var TEXT = {
    bg: {
      badge: 'AI асистент',
      close: 'Затворете чата',
      open: 'Отворете чата с асистента',
      accept: 'Разбрах, започнете',
      privacy: 'Политика за поверителност',
      send: 'Изпратете',
      typing: 'Асистентът пише…',
      retry: 'Опитайте отново',
      sendFailed: 'Съобщението не беше изпратено.',
      limit: 'Достигнахте лимита на съобщенията в този разговор. Можете да заявите консултация.',
      busy: 'Асистентът е временно недостъпен. Моля, опитайте по-късно.',
      name: 'Име',
      phone: 'Телефон',
      email: 'Имейл',
      city: 'Град',
      optional: '(по желание)',
      errName: 'Моля, въведете име.',
      errPhone: 'Моля, въведете валиден телефон.',
      errEmail: 'Моля, въведете валиден имейл.',
      errCity: 'Моля, въведете град.',
      errConsent: 'Необходимо е съгласие, за да изпратим заявката.',
      errSubmit: 'Заявката не беше изпратена. Моля, опитайте отново.',
      sending: 'Изпращане…',
      cancel: 'Отказ',
      preview: 'ВЪТРЕШЕН ТЕСТ · непубликувано съдържание · само измислени данни',
      disclosure: 'Отговорите са обща информация, не диагноза.',
    },
    en: {
      badge: 'AI assistant',
      close: 'Close chat',
      open: 'Open the assistant chat',
      accept: 'Understood, start',
      privacy: 'Privacy policy',
      send: 'Send',
      typing: 'The assistant is typing…',
      retry: 'Try again',
      sendFailed: 'The message was not sent.',
      limit: 'You have reached the message limit for this conversation. You can request a consultation.',
      busy: 'The assistant is temporarily unavailable. Please try again later.',
      name: 'Name',
      phone: 'Phone',
      email: 'Email',
      city: 'City',
      optional: '(optional)',
      errName: 'Please enter your name.',
      errPhone: 'Please enter a valid phone number.',
      errEmail: 'Please enter a valid email.',
      errCity: 'Please enter your city.',
      errConsent: 'Consent is needed to send the request.',
      errSubmit: 'The request was not sent. Please try again.',
      sending: 'Sending…',
      cancel: 'Cancel',
      preview: 'INTERNAL TEST · unpublished content · synthetic data only',
      disclosure: 'Answers are general information, not a diagnosis.',
    },
  }

  var CSS =
    ':host{all:initial}' +
    '*{box-sizing:border-box}' +
    '.root{font-family:var(--ca-font);color:var(--ca-text);font-size:15px;line-height:1.45}' +
    'button{font:inherit;color:inherit;cursor:pointer}' +
    '.launcher{position:fixed;right:20px;bottom:var(--ca-bottom,20px);z-index:2147483000;display:flex;align-items:center;gap:10px;' +
    'padding:12px 18px;border:0;border-radius:999px;background:var(--ca-primary);color:var(--ca-on-primary);' +
    'box-shadow:0 6px 24px rgba(0,0,0,.18);font-weight:600}' +
    '.launcher svg{width:20px;height:20px;flex:none}' +
    '.launcher span{display:var(--ca-assistant-label,inline);white-space:nowrap}' +
    '.launcher:focus-visible,.panel button:focus-visible,.panel input:focus-visible,.panel textarea:focus-visible,.panel a:focus-visible{outline:3px solid var(--ca-primary);outline-offset:2px}' +
    '.panel{position:fixed;right:20px;bottom:20px;z-index:2147483001;width:384px;max-width:calc(100vw - 24px);' +
    'height:min(640px,calc(100vh - 40px));height:min(640px,calc(100dvh - 40px));display:flex;flex-direction:column;' +
    'background:var(--ca-surface);border-radius:var(--ca-radius);box-shadow:0 12px 48px rgba(0,0,0,.24);overflow:hidden}' +
    '.panel[hidden],.launcher[hidden]{display:none}' +
    '.head{display:flex;align-items:center;gap:10px;padding:14px 16px;background:var(--ca-primary);color:var(--ca-on-primary)}' +
    '.head h2{margin:0;font-size:16px;font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.badge{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;padding:3px 8px;border-radius:999px;border:1px solid currentColor;opacity:.9;white-space:nowrap}' +
    '.x{background:transparent;border:0;color:inherit;width:36px;height:36px;border-radius:50%;font-size:22px;line-height:1;flex:none}' +
    '.preview{background:#7a1f1f;color:#fff;font-size:11px;font-weight:600;padding:5px 12px;text-align:center}' +
    '.log{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain}' +
    '.msg{max-width:86%;padding:10px 13px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.bot{align-self:flex-start;background:color-mix(in srgb,var(--ca-primary) 8%,var(--ca-surface));border-bottom-left-radius:4px}' +
    '.user{align-self:flex-end;background:var(--ca-primary);color:var(--ca-on-primary);border-bottom-right-radius:4px}' +
    '.note{align-self:stretch;font-size:13px;color:var(--ca-muted);background:color-mix(in srgb,var(--ca-text) 5%,var(--ca-surface));padding:10px 12px;border-radius:10px}' +
    '.note.err{color:#8a1c1c;background:#fdeeee}' +
    '.chips{display:flex;flex-wrap:wrap;gap:8px}' +
    '.chip,.cta,.ghost{border:1px solid var(--ca-primary);background:transparent;color:var(--ca-primary);border-radius:999px;padding:8px 13px;font-size:14px;text-align:left}' +
    '.cta{align-self:flex-start;background:var(--ca-primary);color:var(--ca-on-primary);font-weight:600}' +
    '.typing{align-self:flex-start;display:flex;gap:4px;padding:12px 14px}' +
    '.typing i{width:7px;height:7px;border-radius:50%;background:var(--ca-muted);animation:ca-b 1.2s infinite}' +
    '.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}' +
    '@keyframes ca-b{0%,60%,100%{opacity:.25}30%{opacity:1}}' +
    '@media (prefers-reduced-motion:reduce){.typing i{animation:none;opacity:.6}}' +
    '.card{align-self:stretch;border:1px solid color-mix(in srgb,var(--ca-text) 14%,transparent);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}' +
    '.card h3{margin:0;font-size:15px}' +
    '.card p{margin:0;font-size:13px;color:var(--ca-muted)}' +
    'label{display:flex;flex-direction:column;gap:4px;font-size:13px;font-weight:600}' +
    'label small{font-weight:400;color:var(--ca-muted)}' +
    'input[type=text],input[type=tel],input[type=email],textarea{font:inherit;font-size:16px;color:var(--ca-text);background:var(--ca-surface);' +
    'border:1px solid color-mix(in srgb,var(--ca-text) 28%,transparent);border-radius:10px;padding:10px 12px;width:100%}' +
    '.check{flex-direction:row;align-items:flex-start;gap:8px;font-weight:400}' +
    '.check input{margin-top:3px;width:18px;height:18px;flex:none}' +
    '.fielderr{font-size:12px;color:#8a1c1c;font-weight:400}' +
    '.row{display:flex;gap:8px;flex-wrap:wrap}' +
    '.primary{border:0;background:var(--ca-primary);color:var(--ca-on-primary);border-radius:10px;padding:11px 16px;font-weight:600}' +
    '.primary[disabled]{opacity:.6;cursor:default}' +
    '.ghost{border-radius:10px;padding:10px 14px}' +
    '.hp{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}' +
    '.foot{border-top:1px solid color-mix(in srgb,var(--ca-text) 10%,transparent);padding:10px 12px 8px}' +
    '.compose{display:flex;gap:8px;align-items:flex-end}' +
    '.compose textarea{resize:none;max-height:120px;min-height:44px}' +
    '.send{flex:none;width:44px;height:44px;border:0;border-radius:50%;background:var(--ca-primary);color:var(--ca-on-primary);display:grid;place-items:center}' +
    '.send[disabled]{opacity:.5;cursor:default}' +
    '.send svg{width:18px;height:18px}' +
    '.fine{display:flex;justify-content:space-between;gap:8px;align-items:center;margin-top:6px;font-size:11px;color:var(--ca-muted)}' +
    '.fine button{flex:none;white-space:nowrap;background:none;border:0;padding:4px 0;color:var(--ca-primary);font-size:12px;font-weight:600;text-decoration:underline;text-underline-offset:3px}' +
    '.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
    '@media (max-width:480px){.panel{right:0;bottom:0;width:100vw;max-width:100vw;height:100vh;height:100dvh;border-radius:0}' +
    '.launcher{right:14px;bottom:var(--ca-bottom-mobile,var(--ca-bottom,14px));padding:0;width:52px;height:52px;justify-content:center}' +
    '.launcher span{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
    '.launcher svg{width:24px;height:24px}}'

  var state = {
    config: null,
    token: null,
    mode: 'public',
    history: [],
    userMessages: 0,
    busy: false,
    leadSent: false,
    formOpen: false,
    ctaShown: false,
    opened: false,
  }
  var t = TEXT.bg
  var el = {}

  // ------------------------------------------------------------ host hooks
  function host() {
    return window.ClearAdvanceAssistant || {}
  }
  function emit(name, detail) {
    // Funnel position only. Never a name, a message or anything about health.
    try {
      if (typeof host().onEvent === 'function') host().onEvent(name, detail || {})
      window.dispatchEvent(new CustomEvent('clearadvance:assistant', { detail: { name: name, data: detail || {} } }))
    } catch (e) {}
  }
  function marketingConsent() {
    try {
      return typeof host().getMarketingConsent === 'function' && host().getMarketingConsent() === true
    } catch (e) {
      return false
    }
  }

  // The visit's attribution, read once at load: what brought the visitor is
  // decided by how they arrived, not by where they were when they asked.
  var TOUCH_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id', 'fbclid', 'gclid', 'wbraid', 'gbraid', 'ttclid', 'msclkid']
  var landing = (function () {
    var touch = {}
    try {
      var params = new URLSearchParams(location.search)
      TOUCH_KEYS.forEach(function (key) {
        var value = params.get(key)
        if (value) touch[key] = value.slice(0, 300)
      })
    } catch (e) {}
    return { touch: touch, url: location.href.slice(0, 500), referrer: (document.referrer || '').slice(0, 500) }
  })()
  function cookie(name) {
    var match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'))
    return match ? decodeURIComponent(match[1]) : undefined
  }
  function attribution() {
    var own = null
    try {
      if (typeof host().getAttribution === 'function') own = host().getAttribution()
    } catch (e) {}
    var consent = marketingConsent()
    var base = {
      first_touch: landing.touch,
      last_touch: landing.touch,
      landing_page: landing.url,
      referrer: landing.referrer,
      // Advertising identifiers travel only with the visitor's yes. The
      // platform checks again and drops them without it.
      fbp: consent ? cookie('_fbp') : undefined,
      fbc: consent ? cookie('_fbc') : undefined,
    }
    if (own && typeof own === 'object') {
      Object.keys(base).forEach(function (key) {
        if (own[key] !== undefined && own[key] !== null) base[key] = own[key]
      })
    }
    base.consent_marketing = consent
    return base
  }

  // ------------------------------------------------------------------ http
  function request(path, options) {
    var headers = { 'Content-Type': 'application/json' }
    if (state.token) headers.Authorization = 'Bearer ' + state.token
    return fetch(path, {
      method: options.method || 'POST',
      headers: options.method === 'GET' ? undefined : headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: options.credentials || 'omit',
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return { ok: false, error: 'bad_response' }
        })
        .then(function (body) {
          body.__status = res.status
          return body
        })
    })
  }

  // What the visitor did, for the conversation record the notice tells them
  // about: a name from a short fixed list, never text. Sent only once a session
  // exists - that is, after the notice was accepted - and never waited for.
  function record(name, from) {
    if (!state.token) return
    try {
      fetch(API + '/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + state.token },
        body: JSON.stringify(from ? { name: name, from: from } : { name: name }),
        credentials: 'omit',
        keepalive: true,
      }).catch(function () {})
    } catch (e) {}
  }

  function openSession() {
    if (previewEndpoint) {
      // An operator's preview: the platform checks the signed-in user itself.
      return request(previewEndpoint, { credentials: 'same-origin', body: {} }).then(applySession)
    }
    return request(API + '/session', {
      body: { assistant: assistantId, notice_accepted: true, website: el.hp ? el.hp.value : '' },
    }).then(applySession)
  }
  function applySession(body) {
    if (!body.ok) return body
    state.token = body.token
    state.mode = body.mode || 'public'
    if (body.config) state.config = body.config
    return body
  }

  // ------------------------------------------------------------------- dom
  function h(tag, attrs, children) {
    var node = document.createElement(tag)
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === 'text') node.textContent = attrs[key]
      else if (key === 'on') Object.keys(attrs.on).forEach(function (ev) { node.addEventListener(ev, attrs.on[ev]) })
      else if (attrs[key] !== null && attrs[key] !== undefined && attrs[key] !== false) node.setAttribute(key, attrs[key] === true ? '' : attrs[key])
    })
    ;(children || []).forEach(function (child) { if (child) node.appendChild(child) })
    return node
  }
  function svg(path) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', '0 0 24 24')
    s.setAttribute('fill', 'none')
    s.setAttribute('stroke', 'currentColor')
    s.setAttribute('stroke-width', '2')
    s.setAttribute('stroke-linecap', 'round')
    s.setAttribute('stroke-linejoin', 'round')
    s.setAttribute('aria-hidden', 'true')
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    p.setAttribute('d', path)
    s.appendChild(p)
    return s
  }
  function scrollDown() {
    el.log.scrollTop = el.log.scrollHeight
  }
  function add(node) {
    el.log.appendChild(node)
    scrollDown()
    return node
  }
  function bubble(role, text) {
    return add(h('div', { class: 'msg ' + (role === 'user' ? 'user' : 'bot'), text: text }))
  }
  function note(text, isError) {
    return add(h('div', { class: 'note' + (isError ? ' err' : ''), role: isError ? 'alert' : null, text: text }))
  }
  function setBusy(busy) {
    state.busy = busy
    el.send.disabled = busy || !state.token
    if (busy) {
      el.typing = add(h('div', { class: 'typing', role: 'status' }, [h('i'), h('i'), h('i'), h('span', { class: 'sr', text: t.typing })]))
    } else if (el.typing) {
      el.typing.remove()
      el.typing = null
    }
  }

  function build() {
    var c = state.config
    t = TEXT[c.locale] || TEXT.bg
    var hostNode = h('div', { 'data-clearadvance-assistant': '' })
    var shadow = hostNode.attachShadow({ mode: 'open' })
    var root = h('div', { class: 'root', lang: c.locale })
    root.style.setProperty('--ca-primary', c.brand.primary)
    root.style.setProperty('--ca-on-primary', c.brand.on_primary)
    root.style.setProperty('--ca-surface', c.brand.surface)
    root.style.setProperty('--ca-text', c.brand.text)
    root.style.setProperty('--ca-muted', c.brand.muted)
    root.style.setProperty('--ca-radius', c.brand.radius)
    // Unset, the widget takes the page's own typeface: it should read as part
    // of the clinic's site, not as something bolted on.
    var pageFont = ''
    try {
      pageFont = getComputedStyle(document.body).fontFamily
    } catch (e) {}
    root.style.setProperty('--ca-font', c.brand.font || pageFont || 'system-ui, sans-serif')
    if (bottom !== null) root.style.setProperty('--ca-bottom', bottom + 'px')
    if (bottomMobile !== null) root.style.setProperty('--ca-bottom-mobile', bottomMobile + 'px')
    shadow.appendChild(h('style', { text: CSS }))

    el.launcher = h('button', { class: 'launcher', type: 'button', 'aria-label': t.open, 'aria-haspopup': 'dialog', on: { click: open } }, [
      svg('M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z'),
      h('span', { text: c.launcher_label }),
    ])

    el.log = h('div', { class: 'log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions' })
    el.input = h('textarea', {
      rows: '1',
      maxlength: String(c.max_message_chars),
      placeholder: c.placeholder,
      'aria-label': c.placeholder,
      disabled: true,
      on: {
        keydown: function (e) {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            submitMessage()
          }
        },
        input: function () {
          el.input.style.height = 'auto'
          el.input.style.height = Math.min(el.input.scrollHeight, 120) + 'px'
        },
      },
    })
    el.send = h('button', { class: 'send', type: 'button', 'aria-label': t.send, disabled: true, on: { click: submitMessage } }, [svg('M5 12h14M13 6l6 6-6 6')])
    el.footCta = h('button', { type: 'button', text: c.cta_label, hidden: true, on: { click: function () { emit('cta_clicked', { from: 'footer' }); record('cta_clicked', 'footer'); showForm() } } })

    el.panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'false', 'aria-label': c.clinic_name + ' · ' + t.badge, hidden: true }, [
      h('div', { class: 'head' }, [
        h('h2', { text: c.clinic_name }),
        h('span', { class: 'badge', text: t.badge }),
        h('button', { class: 'x', type: 'button', 'aria-label': t.close, text: '×', on: { click: close } }),
      ]),
      state.mode === 'preview' || previewEndpoint ? h('div', { class: 'preview', text: t.preview }) : null,
      el.log,
      h('div', { class: 'foot' }, [
        h('div', { class: 'compose' }, [el.input, el.send]),
        h('div', { class: 'fine' }, [h('span', { text: t.disclosure }), el.footCta]),
      ]),
    ])
    el.panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close()
    })

    root.appendChild(el.launcher)
    root.appendChild(el.panel)
    shadow.appendChild(root)
    document.body.appendChild(hostNode)
    // Tells the page's own CSS there is now a chat button to make room for.
    document.documentElement.setAttribute('data-ca-assistant', 'ready')

    // On a phone the keyboard covers the bottom of the layout viewport. Size
    // the panel to what is actually visible so the input stays on screen.
    if (window.visualViewport) {
      var fit = function () {
        if (window.innerWidth <= 480 && !el.panel.hidden) {
          el.panel.style.height = window.visualViewport.height + 'px'
          scrollDown()
        } else {
          el.panel.style.height = ''
        }
      }
      window.visualViewport.addEventListener('resize', fit)
      el.fit = fit
    }
  }

  function open() {
    el.panel.hidden = false
    el.launcher.hidden = true
    if (el.fit) el.fit()
    if (!state.opened) {
      state.opened = true
      emit('assistant_opened')
      showNotice()
    }
    var focusable = el.panel.querySelector('.card button, textarea:not([disabled])')
    if (focusable) focusable.focus()
  }
  function close() {
    el.panel.hidden = true
    el.launcher.hidden = false
    el.launcher.focus()
    record('closed')
    if (state.userMessages > 0 && !state.leadSent) emit('assistant_closed_without_lead', { messages: state.userMessages })
  }

  // The visitor reads what this is before a single message is processed.
  function showNotice() {
    var c = state.config
    el.hp = h('input', { class: 'hp', type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' })
    var accept = h('button', { class: 'primary', type: 'button', text: t.accept })
    var card = h('div', { class: 'card' }, [
      h('p', { text: c.notice }),
      c.privacy_url ? h('p', {}, [h('a', { href: c.privacy_url, target: '_blank', rel: 'noopener', text: t.privacy })]) : null,
      el.hp,
      h('div', { class: 'row' }, [accept]),
    ])
    accept.addEventListener('click', function () {
      accept.disabled = true
      openSession()
        .then(function (body) {
          if (!body.ok) {
            accept.disabled = false
            note(t.busy, true)
            return
          }
          card.remove()
          start()
        })
        .catch(function () {
          accept.disabled = false
          note(t.busy, true)
        })
    })
    add(card)
    accept.focus()
  }

  function start() {
    var c = state.config
    bubble('assistant', c.greeting)
    if (c.suggestions.length) {
      var chips = h('div', { class: 'chips' })
      c.suggestions.forEach(function (text) {
        chips.appendChild(
          h('button', {
            class: 'chip',
            type: 'button',
            text: text,
            on: {
              click: function () {
                emit('suggestion_clicked')
                record('suggestion_clicked')
                chips.remove()
                send(text)
              },
            },
          }),
        )
      })
      el.chips = add(chips)
    }
    el.input.disabled = false
    el.send.disabled = false
    el.footCta.hidden = false
    el.input.focus()
  }

  function submitMessage() {
    var text = el.input.value.trim()
    if (!text || state.busy || !state.token) return
    el.input.value = ''
    el.input.style.height = 'auto'
    send(text)
  }

  function send(text, isRetry) {
    if (el.chips) {
      el.chips.remove()
      el.chips = null
    }
    if (!isRetry) {
      bubble('user', text)
      state.userMessages += 1
      if (state.userMessages === 1) emit('first_message')
      if (state.userMessages === 3) emit('engaged')
    }
    setBusy(true)
    var history = state.history.slice(-12)
    return request(API + '/message', { body: { message: text, history: history } })
      .then(function (body) {
        if (!body.ok && body.error === 'expired' && !isRetry) {
          // The session ran out while the tab sat open. Open another, once.
          setBusy(false)
          state.token = null
          return openSession().then(function (opened) {
            if (opened.ok) return send(text, true)
            failed(text)
          })
        }
        setBusy(false)
        if (!body.ok) {
          if (body.error === 'message_budget' || body.error === 'token_budget') {
            note(t.limit)
            cta()
            return
          }
          failed(text)
          return
        }
        state.history.push({ role: 'user', content: text })
        state.history.push({ role: 'assistant', content: body.reply })
        bubble('assistant', body.reply)
        if (body.open_form && !state.leadSent) showForm()
        else if (body.offer_consultation && !state.leadSent) cta()
      })
      .catch(function () {
        setBusy(false)
        failed(text)
      })
  }

  function failed(text) {
    var box = note(t.sendFailed, true)
    var row = h('div', { class: 'row' }, [
      h('button', {
        class: 'ghost',
        type: 'button',
        text: t.retry,
        on: {
          click: function () {
            box.remove()
            send(text, true)
          },
        },
      }),
    ])
    box.appendChild(row)
    // Whatever broke, asking to be contacted still works.
    cta()
  }

  function cta() {
    if (state.leadSent || state.formOpen) return
    if (!state.ctaShown) {
      state.ctaShown = true
      emit('cta_shown')
    }
    // One offer on screen at a time, however often it is made.
    if (el.cta) el.cta.remove()
    el.cta = add(
      h('button', {
        class: 'cta',
        type: 'button',
        text: state.config.cta_label,
        on: {
          click: function (e) {
            emit('cta_clicked', { from: 'conversation' })
            record('cta_clicked', 'conversation')
            e.currentTarget.remove()
            el.cta = null
            showForm()
          },
        },
      }),
    )
  }

  // ------------------------------------------------------------------ form
  function field(label, type, name, rule, autocomplete, inputmode) {
    if (rule === 'hidden') return null
    var input = h('input', { type: type, name: name, autocomplete: autocomplete, inputmode: inputmode || null, required: rule === 'required', 'aria-required': rule === 'required' ? 'true' : null })
    var err = h('span', { class: 'fielderr', role: 'alert' })
    var node = h('label', {}, [h('span', {}, [document.createTextNode(label + ' '), rule === 'optional' ? h('small', { text: t.optional }) : null]), input, err])
    return { node: node, input: input, err: err }
  }

  function showForm() {
    if (state.formOpen || state.leadSent || !state.token) return
    state.formOpen = true
    record('form_opened')
    if (el.cta) {
      el.cta.remove()
      el.cta = null
    }
    var c = state.config
    var started = false
    var name = field(t.name, 'text', 'name', 'required', 'name')
    var phone = field(t.phone, 'tel', 'tel', 'required', 'tel', 'tel')
    var email = field(t.email, 'email', 'email', c.form.email, 'email', 'email')
    var city = field(t.city, 'text', 'city', c.form.city, 'address-level2')
    var consent = h('input', { type: 'checkbox', name: 'consent' })
    var consentErr = h('span', { class: 'fielderr', role: 'alert' })
    var formErr = h('span', { class: 'fielderr', role: 'alert' })
    var submit = h('button', { class: 'primary', type: 'submit', text: c.form.submit_label })
    var cancel = h('button', { class: 'ghost', type: 'button', text: t.cancel })
    var form = h('form', { class: 'card', novalidate: true, 'aria-label': c.form.title }, [
      h('h3', { text: c.form.title }),
      name.node,
      phone.node,
      email && email.node,
      city && city.node,
      h('label', { class: 'check' }, [consent, h('span', { text: c.form.consent_label })]),
      consentErr,
      c.privacy_url ? h('p', {}, [h('a', { href: c.privacy_url, target: '_blank', rel: 'noopener', text: t.privacy })]) : null,
      formErr,
      h('div', { class: 'row' }, [submit, cancel]),
    ])
    form.addEventListener('input', function () {
      if (!started) {
        started = true
        emit('lead_form_started')
      }
    })
    cancel.addEventListener('click', function () {
      record('form_cancelled')
      form.remove()
      state.formOpen = false
      el.input.focus()
    })
    form.addEventListener('submit', function (e) {
      e.preventDefault()
      var ok = true
      var check = function (f, bad, message) {
        if (!f) return
        f.err.textContent = bad ? message : ''
        if (bad && ok) f.input.focus()
        if (bad) ok = false
      }
      check(name, name.input.value.trim().length < 2, t.errName)
      check(phone, phone.input.value.replace(/\D/g, '').length < 8, t.errPhone)
      if (email) {
        var ev = email.input.value.trim()
        check(email, (c.form.email === 'required' && !ev) || (ev && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(ev)), t.errEmail)
      }
      if (city) check(city, c.form.city === 'required' && city.input.value.trim().length < 2, t.errCity)
      consentErr.textContent = consent.checked ? '' : t.errConsent
      if (!consent.checked) ok = false
      if (!ok) return

      submit.disabled = true
      submit.textContent = t.sending
      formErr.textContent = ''
      var a = attribution()
      var payload = {
        name: name.input.value.trim(),
        phone: phone.input.value.trim(),
        email: email ? email.input.value.trim() : undefined,
        city: city ? city.input.value.trim() : undefined,
        consent_privacy: true,
        consent_marketing: a.consent_marketing,
        first_touch: a.first_touch,
        last_touch: a.last_touch,
        landing_page: a.landing_page,
        referrer: a.referrer,
        fbp: a.fbp,
        fbc: a.fbc,
        history: state.history.slice(-12),
      }
      var attempt = function (retried) {
        return request(API + '/lead', { body: payload }).then(function (body) {
          if (!body.ok && body.error === 'expired' && !retried) {
            state.token = null
            return openSession().then(function (opened) {
              return opened.ok ? attempt(true) : body
            })
          }
          return body
        })
      }
      attempt(false)
        .then(function (body) {
          if (!body.ok) throw body
          // Only now, with the platform's acknowledgement, is it "sent".
          state.leadSent = true
          state.formOpen = false
          form.remove()
          el.footCta.hidden = true
          note(c.form.success)
          emit('lead_submitted', { event_id: body.event_id })
          el.input.focus()
        })
        .catch(function (body) {
          submit.disabled = false
          submit.textContent = c.form.submit_label
          var byField = { name: [name, t.errName], phone: [phone, t.errPhone], email: [email, t.errEmail], city: [city, t.errCity] }
          var hit = body && body.error === 'invalid_input' && byField[body.field]
          if (hit && hit[0]) {
            hit[0].err.textContent = hit[1]
            hit[0].input.focus()
          } else {
            formErr.textContent = t.errSubmit
          }
          emit('lead_failed')
        })
    })
    add(form)
    name.input.focus()
  }

  // ------------------------------------------------------------------ boot
  function boot() {
    var ready = previewEndpoint
      ? request(previewEndpoint + '?config=1', { method: 'GET', credentials: 'same-origin' })
      : request(API + '/config?assistant=' + encodeURIComponent(assistantId), { method: 'GET' })
    ready
      .then(function (body) {
        // Off, unknown or not this page's assistant: draw nothing at all.
        if (!body.ok || !body.config) return
        state.config = body.config
        build()
      })
      .catch(function () {})
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()

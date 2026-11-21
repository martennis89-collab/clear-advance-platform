import type { TenantPack } from '@/lib/assistant/content/types'

/**
 * SNAP Dental Care - Invisalign. The first tenant pack.
 *
 * Everything here is seeded as a DRAFT and the assistant is seeded DISABLED.
 * Clinical and clinic statements are for Dr Sashka Hadzhieva to approve;
 * commercial statements (price, payment) are for Martin to verify first.
 *
 * Read the `source` on each entry before approving it - several say plainly
 * that the fact was observed, not confirmed.
 *
 * Deliberately absent, because nobody has confirmed them:
 *  - any promise about how fast the clinic calls back
 *  - instalment terms (number, deposit, who finances)
 *  - whether the consultation fee is zero for every patient in every case
 */
export const SNAP_DENTAL_CARE: TenantPack = {
  organizationSlug: 'snap-dental-care',
  service: 'invisalign',
  locale: 'bg',
  // The second is where the page is served until invisalign.snapdental.eu has
  // its DNS record. Remove it once the domain resolves.
  allowedOrigins: ['https://invisalign.snapdental.eu', 'https://snap-invisalign-lp.vercel.app'],
  config: {
    clinic_name: 'SNAP Dental Care',
    service_label: 'Invisalign',
    greeting:
      'Здравейте! 👋 Аз съм виртуалният AI асистент на {clinic}.\n\nМога да Ви помогна с информация за Invisalign, как протича лечението, какво влияе върху цената и как да заявите консултация.\n\nКакво бихте искали да знаете?',
    suggestions: [
      'Подходящ ли е Invisalign за мен?',
      'Колко струва лечението?',
      'Колко време продължава?',
      'Invisalign за деца',
      'Искам консултация',
    ],
    // -2: the notice now says the conversation is kept for up to 30 days.
    notice_version: 'snap-draft-2',
    // The landing page's own privacy notice, at its section on the assistant.
    // On the Vercel address while invisalign.snapdental.eu has no DNS record;
    // point it at the clinic's domain once that resolves.
    privacy_url: 'https://snap-invisalign-lp.vercel.app/privacy#assistant',
    // Same contact fields as the page's own form (project decision D-23).
    form: { email: 'required', city: 'required' },
    // The landing page's own design tokens (--ink, --paper, --surface, --muted
    // in snap-invisalign-lp/public/index.html), so the chat reads as part of it.
    brand: {
      primary: '#1a1a1a',
      on_primary: '#f6f2ec',
      surface: '#fbf8f3',
      text: '#1a1a1a',
      muted: '#6f6757',
      radius: '16px',
    },
  },
  entries: [
    {
      slug: 'clinic-identity',
      category: 'клиника',
      kind: 'clinic',
      title: 'За SNAP Dental Care',
      body: 'SNAP Dental Care е дентална практика в София. Лечението с Invisalign в клиниката се води от д-р Сашка Хаджиева – тя извършва прегледа, изготвя и одобрява плана на лечение и проследява лечението.',
      source: 'snapdental.eu (преглед на сайта, 15.11.2026). За одобрение от д-р Хаджиева.',
    },
    {
      slug: 'doctor',
      category: 'клиника',
      kind: 'clinic',
      title: 'Д-р Сашка Хаджиева',
      body: 'Д-р Сашка Хаджиева е лекар по дентална медицина, магистър от Медицинския университет – София, с над 12 години опит. В практиката си работи в областта на ендодонтията, хирургията и имплантологията, естетичната дентална медицина и лечението с Invisalign.',
      source: 'snapdental.eu (преглед на сайта, 15.11.2026). Формулировката да се потвърди от д-р Хаджиева.',
    },
    {
      slug: 'provider-status',
      category: 'клиника',
      kind: 'clinic',
      title: 'Invisalign в SNAP Dental Care',
      body: 'SNAP Dental Care е Invisalign provider – клиниката работи с оригиналната система Invisalign на Align Technology.',
      source: 'Потвърдено от Мартин (решение D-19). Писмено потвърждение от д-р Хаджиева и правилата на Align за формулировката – предстоят.',
    },
    {
      slug: 'location',
      category: 'контакт',
      kind: 'clinic',
      title: 'Къде се намира клиниката',
      body: 'Клиниката се намира в София, ж.к. Манастирски ливади, ул. „Лъвски рид" 8, бл. 3. Консултациите и лечението се провеждат на място в клиниката.',
      source: 'Адрес от snapdental.eu (15.11.2026). НЕПРОВЕРЕН – да се потвърди преди одобрение.',
    },
    {
      slug: 'working-hours',
      category: 'контакт',
      kind: 'clinic',
      title: 'Работно време',
      body: 'Клиниката работи от понеделник до петък, от 09:00 до 19:00 часа.',
      source: 'snapdental.eu и лендинг страницата (21.11.2026). Да се потвърди от клиниката преди одобрение.',
    },
    {
      slug: 'consultation-process',
      category: 'консултация',
      kind: 'clinic',
      title: 'Как протича консултацията',
      body: 'След като оставите заявка, екипът на клиниката се свързва с Вас по телефона, за да обсъди повода за запитването и да уговори час за консултация. На консултацията д-р Хаджиева Ви преглежда и, ако прецени, че Invisalign може да е подходящ за Вас, се прави дигитално сканиране на зъбите – без класически отпечатъци – и Ви се показва симулация на това как може да изглежда усмивката Ви. Симулацията е възможен резултат, а не гаранция. След това Вие решавате дали да започнете лечение.',
      source: 'Офертата от лендинг страницата, потвърдена от Мартин (D-19). Одобрение от д-р Хаджиева – предстои.',
    },
    {
      slug: 'consultation-fee',
      category: 'консултация',
      kind: 'commercial',
      title: 'Цена на консултацията',
      body: 'Първоначалното обаждане и консултацията за Invisalign в SNAP Dental Care са безплатни.',
      source: 'Потвърдено от Мартин (D-19). НЕПРОВЕРЕНО като търговско условие – остава чернова до изрично одобрение.',
    },
    {
      slug: 'treatment-price',
      category: 'цена',
      kind: 'commercial',
      title: 'Цена на лечението с Invisalign',
      body: 'Цената на лечение Invisalign Comprehensive в SNAP Dental Care е 4000 €. Точната цена за конкретния случай се потвърждава след преглед и изготвяне на план на лечение, защото зависи от вида и обема на лечението.',
      source: 'Работна цена за планиране (4000 €). НЕ Е ОДОБРЕНА за публикуване – да не се одобрява, преди Мартин и д-р Хаджиева да я потвърдят.',
    },
    {
      slug: 'payment-options',
      category: 'цена',
      kind: 'commercial',
      title: 'Начини на плащане',
      body: 'Лечението може да се плати по три начина: на вноски при 0% лихва, на две плащания – първото при одобряване на плана на лечение и второто при поставяне на първите алайнери – или наведнъж. Броят на вноските и графикът се уговарят на консултацията.',
      source: 'Решения D-21 и D-24 (Мартин). Условията по вноските (брой, първа вноска, кой финансира) НЕ СА потвърдени – чернова до одобрение.',
    },
    {
      slug: 'children-at-snap',
      category: 'възраст',
      kind: 'clinic',
      title: 'Лечение на деца и тийнейджъри в клиниката',
      body: 'В SNAP Dental Care се правят прегледи за деца и тийнейджъри, при които д-р Хаджиева преценява дали има нужда от ортодонтско лечение и какъв подход е подходящ. Не всяко дете има нужда от ранно лечение; това се решава след прегледа.',
      source: 'Решение D-20. Д-р Хаджиева трябва да потвърди, че лекува деца 6–10 г. с Invisalign First, и да одобри формулировката.',
    },
    {
      slug: 'next-steps',
      category: 'консултация',
      kind: 'clinic',
      title: 'Какво се случва, след като оставите заявка',
      body: 'След като изпратите заявката си, екипът на клиниката ще се свърже с Вас по телефона. Заявката не е запазен час – часът за консултация се уговаря по време на разговора.',
      source: 'Без обещание за срок на обаждане – срокът („следващия работен ден") не е потвърден.',
    },
  ],
}

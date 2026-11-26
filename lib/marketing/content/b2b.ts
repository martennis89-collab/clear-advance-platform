/**
 * The playbook for the agency's own advertising: ClearAdvance speaking to
 * dentists, clinic owners and practice managers.
 *
 * The fifteen angles are the agency's own list and load as reviewed. The copy
 * beneath them makes no claim that would need a client name, a number or a
 * result to be true; a concept that could only work with such proof carries
 * `requires: ['case_studies']` and stays out of use until one exists and its
 * subject has agreed to it.
 */
import type { SeedAngle, SeedConcept, SeedItem, SeedPlaybook } from '../service.ts'

/** The one call to action for B2B. A conversation, not a demo and not a sign-up. */
const CTA = 'Заяви разговор с нас'

const RESTRICT = 'No invented case studies, client names, figures, years of experience or guarantees. Describe only capabilities that are live for clients today. No disparagement of named agencies.'
const LANDING = 'The B2B page opens with the same statement, explains the method in plain terms and offers one action: request a conversation. No results are quoted without a documented, consented case.'
const PRODUCTION = 'ClearAdvance brand palette and type. Real screens only where shown, with demo data and no patient information. No stock "happy dentist" imagery.'

interface Links { p: string[]; m: string[]; o: string[]; aw?: number[]; req?: string[]; also?: string[] }

function concept(
  code: string, title: string, idea: string, visual: string, formats: string[],
  primary_text: string, headline: string, hooks: [string, string], hypothesis: string, links: Links,
): SeedConcept {
  return {
    code, title, idea, visual, formats, primary_text, headline, cta: CTA, hypothesis,
    restrictions: RESTRICT, landing: LANDING, production: PRODUCTION,
    personas: links.p, motivations: links.m, objections: links.o,
    ...(links.aw ? { awareness: links.aw } : {}), ...(links.req ? { requires: links.req } : {}), ...(links.also ? { also_angles: links.also } : {}),
    hooks: hooks.map((text) => ({ text })),
  }
}

function angle(
  n: number, title: string, motivation: string, description: string, example_hook: string, restrictions: string, awareness: number[], concepts: SeedConcept[],
): SeedAngle {
  return { code: `B2B-A${String(n).padStart(2, '0')}`, title, motivation, description, example_hook, restrictions, awareness, priority: n * 10, reviewed: true, concepts }
}

const item = (kind: SeedItem['kind'], code: string, title: string, body: string, data?: Record<string, unknown>): SeedItem =>
  ({ kind, code, title, body, ...(data ? { data } : {}) })

const items: SeedItem[] = [
  item('persona', 'P01', 'Clinic owners', 'Own one or more practices and carry the commercial risk. Want predictable growth in the treatments they choose and a partner who reports honestly. Held back by earlier spend that produced little they could trace.'),
  item('persona', 'P02', 'Individual dentists', 'Practitioners building a personal patient base, often inside a shared clinic. Want patients for the treatments they are trained in. Held back by time and by discomfort with self-promotion.'),
  item('persona', 'P03', 'Practice managers', 'Run reception, scheduling and suppliers. Want fewer tools and fewer loose ends; judge a partner by how much work it adds or removes. Held back by a team that is already stretched.'),
  item('persona', 'P04', 'Specialists', 'Orthodontists, implantologists, periodontists and others whose cases are high-value and referral-dependent. Want relevant enquiries for a narrow service. Held back by generic campaigns that bring the wrong patients.'),
  item('persona', 'P05', 'Clinics seeking visibility', 'New or recently moved practices that are not yet known locally. Want to be found and to look credible when they are.'),
  item('persona', 'P06', 'Clinics seeking relevant enquiries', 'Already advertise and receive enquiries, too many of which do not fit. Want quality over volume.'),
  item('persona', 'P07', 'Clinics with inconsistent marketing', 'Campaigns start and stop with the calendar and the owner\'s energy. Want a steady system.'),
  item('persona', 'P08', 'Clinics disappointed by agencies', 'Have paid for reach, likes and reports they could not connect to patients. Sceptical; want proof of method before promises.'),
  item('persona', 'P09', 'Clinics interested in AI operations', 'Curious about assistants and automation for enquiries and follow-up. Want practical use without clinical or reputational risk.'),
  item('motivation', 'M01', 'Predictable flow of relevant patients', 'Enquiries for chosen treatments that turn into attended consultations.'),
  item('motivation', 'M02', 'Knowing what the spend produces', 'Seeing the path from budget to booked and attended consultations.'),
  item('motivation', 'M03', 'A partner who understands dentistry', 'Not having to explain the difference between a check-up and a treatment plan.'),
  item('motivation', 'M04', 'Less operational load', 'Fewer vendors, fewer tools, fewer missed enquiries.'),
  item('motivation', 'M05', 'A credible professional image', 'Looking as good online as the clinic is in person.'),
  item('motivation', 'M06', 'Using AI sensibly', 'Faster answers and steadier follow-up, under the clinic\'s control.'),
  item('motivation', 'M07', 'Continuous improvement', 'Marketing that learns from outcomes instead of repeating itself.'),
  item('objection', 'O01', 'We tried advertising and it did not work', 'Ask what was measured and what happened after the enquiry. Usually the weakness lies in the message, the page or the follow-up, not in the channel. Offer to look at the whole path.'),
  item('objection', 'O02', 'Agencies report numbers that mean nothing to us', 'Agree. Show the questions our report answers and that every rate names what it is a share of.'),
  item('objection', 'O03', 'Our reception has no time for more leads', 'Fewer, more relevant enquiries and a structured follow-up reduce load; explain how.'),
  item('objection', 'O04', 'AI near patients worries us', 'The assistant answers only from knowledge the clinic approved, does not diagnose, and hands over to people. Describe only what is live.'),
  item('objection', 'O05', 'It is too expensive', 'Discuss the economics honestly in the conversation: budget, expected ranges as forecasts labelled as forecasts, and what would make it not worth doing.'),
  item('objection', 'O06', 'We get patients by recommendation', 'Recommendation is the best source and stays so. Advertising is for the treatments and capacity the clinic wants to grow deliberately.'),
  item('objection', 'O07', 'We do not want to promise patients things', 'Neither do we. Conservative, compliant copy is a rule of the method.'),
  item('offer_template', 'OT01', 'Discovery conversation', 'A first conversation about the clinic\'s goals, treatments and current patient journey. No proposal is pushed in the call.', {
    outcome: 'To know whether and how structured patient acquisition could work for this clinic.',
    confidence: 'A specific conversation about their treatments and journey, with someone who knows dental practice.',
    uncertainty: 'Fear of a sales pitch; earlier disappointment.',
    effort: 'One call. State the real length only as the agency actually keeps it.',
    first_step: 'Request a conversation; say who replies and when, as actually practised.',
    pricing: 'Agency fees are discussed in the conversation; none are invented in advertising.',
    includes: 'Questions about goals and capacity, a look at the current path from advertisement to appointment, an honest view of fit.',
    differentiator: 'Dental-only focus and a method that follows the patient past the lead.',
    proof: 'The method itself and sample reports with demo data. Case studies only when documented and consented.',
  }),
  item('offer_template', 'OT02', 'Patient-journey review', 'A structured look at where enquiries are lost between advertisement, landing page, first call and consultation.', {
    outcome: 'A clear picture of where the clinic\'s current journey loses patients.',
    confidence: 'A fixed list of things examined, shared in advance.',
    uncertainty: 'Not knowing whether the problem is advertising, the page or follow-up.',
    effort: 'Access to what the clinic already has; a short interview with reception.',
    first_step: 'Request a conversation.',
    pricing: 'As the agency decides and states truthfully.',
    includes: 'Review of ads, landing page, response times and booking process, using counts only and no patient data.',
    differentiator: 'Looks beyond the advertisement to the outcome.',
    proof: 'The clinic\'s own numbers.',
  }),
]

const angles: SeedAngle[] = [
  angle(1, 'Real dental industry experience', 'Working with people who know dental practice',
    'Show understanding of how a dental clinic actually runs: chair time, consultation versus treatment start, reception load, clinical caution. Demonstrate it through specifics, not by claiming it.',
    'Маркетинг от хора, които познават денталната практика.',
    'No years of experience, client counts or names unless documented.', [2, 3, 4], [
      concept('B2B-A01-C01', 'We speak the language of the practice', 'Uses the practice\'s own distinctions - enquiry, first examination, treatment start - to show fluency.', 'Typographic static: three terms stacked, the third highlighted.', ['static_4x5', 'animated_type'],
        'Запитване, първичен преглед, започнато лечение – за Вас това са три различни неща. За нас също. Работим с дентални практики и изграждаме кампаниите около реалния път на пациента във Вашата клиника.',
        'Маркетинг, който говори езика на практиката', ['Маркетинг от хора, които познават денталната практика.', 'Запитването не е пациент. Знаем разликата.'],
        'If we demonstrate fluency in practice terms, then clinic owners will see us as specialists, because generalist agencies do not make these distinctions.', { p: ['P01', 'P04'], m: ['M03'], o: ['O02'], aw: [2, 3] }),
      concept('B2B-A01-C02', 'The questions a generalist never asks', 'A carousel of the questions we ask a clinic before writing a single advertisement.', 'Carousel, one question per card.', ['carousel'],
        'Преди да напишем и една реклама, питаме: кои лечения искате да развивате, какъв е капацитетът на графика Ви, кой отговаря на запитванията и колко бързо. От отговорите зависи всичко останало.',
        'Въпросите преди първата реклама', ['Какво питаме, преди да пуснем реклама?', 'Първо въпроси за клиниката. После кампании.'],
        'If we show our intake questions, then practice managers and owners will recognise operational understanding and request a conversation.', { p: ['P01', 'P03'], m: ['M03', 'M04'], o: ['O01'], aw: [3, 4] }),
    ]),
  angle(2, 'Proprietary patient acquisition methodology', 'A defined method rather than ad hoc campaigns',
    'Present the Patient Acquisition Engine: Discover, Differentiate, Attract, Qualify, Convert, Improve - a closed loop whose objective is patients who attend and, where clinically appropriate, proceed.',
    'Не кампании на парче, а система за привличане на пациенти.',
    'Describe the method; do not attach results to it without documented cases.', [2, 3, 4], [
      concept('B2B-A02-C01', 'Six stages, one loop', 'Lays out the six stages as a loop and shows that advertising is only one of them.', 'Carousel or educational graphic of the loop.', ['carousel', 'educational_graphic'],
        'Рекламата е само един от шест етапа. Методът ни започва с проучване на пазара и на пациентите, минава през офертата, рекламите, квалификацията на запитванията и проследяването и се затваря с данни от Вашия график: кой е дошъл на консултация и кой е започнал лечение.',
        'Шест етапа, един затворен цикъл', ['Не кампании на парче, а система за привличане на пациенти.', 'Рекламата е само един от шест етапа.'],
        'If we show the whole loop, then clinics with inconsistent marketing will see what has been missing and enquire.', { p: ['P07', 'P01'], m: ['M01', 'M07'], o: ['O01'], aw: [3, 4] }),
      concept('B2B-A02-C02', 'The goal is the patient in the chair', 'States the objective of the method in one line: not leads, but relevant patients who attend.', 'Animated type.', ['animated_type', 'static_1x1'],
        'Целта на нашия метод не е брой запитвания. Целта са подходящи пациенти, които идват на консултация и – когато е клинично уместно – започват лечение. Всичко останало е средство.',
        'Целта не е запитване, а пациент', ['Не броим запитвания. Следим кой идва на консултация.', 'Крайната цел е пациентът на стола, не формулярът.'],
        'If we define success as attended patients, then owners tired of lead counts will respond.', { p: ['P06', 'P08'], m: ['M01', 'M02'], o: ['O02'], aw: [2, 3], also: ['B2B-A05'] }),
    ]),
  angle(3, 'Busting the myth that social media advertising does not work for dentistry', 'Reconsidering a channel written off',
    'Address the belief directly and respectfully: where it comes from, what usually went wrong, and what a structured approach changes. No promise that it will work for every clinic.',
    'Рекламата в социалните мрежи не работи за дентални клиники? Зависи как е направена.',
    'No blanket claim that it works for everyone; no figures.', [1, 2, 3], [
      concept('B2B-A03-C01', 'It depends how it is done', 'Takes the sceptic\'s sentence and answers it with a question about method.', 'Typographic static: the myth as a quotation, the reply beneath.', ['static_4x5', 'animated_type'],
        'Много клиники са пробвали реклама във Facebook и Instagram и са останали разочаровани. Често причината не е в канала, а в това какво се случва след клика – страницата, обаждането, проследяването. Нека разгледаме заедно Вашия опит.',
        'Каналът ли е проблемът, или подходът?', ['Рекламата в социалните мрежи не работи за дентални клиники? Зависи как е направена.', 'Пробвали сте реклама и не се е получило. Нека видим защо.'],
        'If we meet the scepticism head-on, then disappointed clinics will engage, because their experience is acknowledged rather than dismissed.', { p: ['P08', 'P01'], m: ['M02'], o: ['O01'], aw: [1, 2] }),
      concept('B2B-A03-C02', 'Where it usually breaks', 'A carousel of the usual weak points: boosted posts, no dedicated page, slow response, no outcome tracking.', 'Carousel.', ['carousel', 'educational_graphic'],
        'Популяризирана публикация, връзка към началната страница, запитване, на което никой не отговаря навреме. Така често изглежда „рекламата, която не работи“. Вижте четирите слаби места, които срещаме най-често, и как се отстраняват.',
        'Къде обикновено се къса веригата', ['Четири причини рекламата на една клиника да не носи пациенти.', 'Популяризираната публикация не е кампания.'],
        'If we diagnose common failures, then clinics will recognise their own and ask for a review.', { p: ['P07', 'P08'], m: ['M02', 'M07'], o: ['O01'], aw: [2, 3], also: ['B2B-A11'] }),
    ]),
  angle(4, 'Relevant patient enquiries versus vanity metrics', 'Measuring what matters to a clinic',
    'Contrast reach, likes and clicks with enquiries that fit the clinic\'s treatments and capacity.',
    'Харесванията не сядат на денталния стол.',
    'Do not mock clinics for past choices; no figures.', [2, 3], [
      concept('B2B-A04-C01', 'Likes do not sit in the chair', 'A sharp, friendly line that separates attention from patients.', 'Typographic static.', ['static_4x5', 'static_1x1'],
        'Обхват, харесвания, кликове – приятни числа, които не запълват графика Ви. Това, което има значение, са запитванията от хора, подходящи за Вашите лечения. Върху тях градим кампаниите.',
        'Важното число е друго', ['Харесванията не сядат на денталния стол.', 'Обхватът не запълва графика.'],
        'If we name the gap between attention and patients, then clinics judging by likes will reconsider and enquire.', { p: ['P06', 'P08'], m: ['M01', 'M02'], o: ['O02'], aw: [2, 3] }),
      concept('B2B-A04-C02', 'What does your report show?', 'Asks the owner to look at their current report and see which questions it answers.', 'Educational graphic: two columns, "what is usually reported" and "what a clinic needs to know".', ['educational_graphic', 'carousel'],
        'Погледнете последния маркетингов отчет, който сте получили. Показва ли колко от запитванията са били подходящи, колко са записали час и колко са дошли? Ако не – липсва най-важната част.',
        'Какво показва Вашият отчет?', ['Какво показва последният Ви маркетингов отчет?', 'Показвания или записани консултации?'],
        'If we prompt a look at their own report, then owners will see the gap themselves and request a conversation.', { p: ['P01', 'P08'], m: ['M02'], o: ['O02'], aw: [3], also: ['B2B-A10'] }),
    ]),
  angle(5, 'The difference between leads and actual patients', 'Following the enquiry to the appointment',
    'Explain the stages between a submitted form and a patient who attends, and why optimising for the cheapest lead often buys the wrong enquiries.',
    'Запитването е начало, не резултат.',
    'No conversion figures unless from a documented case.', [2, 3, 4], [
      concept('B2B-A05-C01', 'From form to chair', 'Shows the stages: enquiry, contacted, qualified, booked, attended, started.', 'Educational graphic of the stages as a simple horizontal path.', ['educational_graphic', 'static_4x5'],
        'Между попълнения формуляр и пациента в кабинета има няколко стъпки: обаждане, квалификация, записан час, проведена консултация. На всяка от тях се губят хора. Ние проследяваме целия път, не само началото му.',
        'От формуляра до кабинета', ['Запитването е начало, не резултат.', 'Колко стъпки има между формуляра и кабинета?'],
        'If we show the stages, then clinics counting leads will see what they are not measuring.', { p: ['P01', 'P06'], m: ['M02', 'M01'], o: ['O02'], aw: [2, 3] }),
      concept('B2B-A05-C02', 'The cheap lead that costs more', 'Explains why the lowest cost per lead is not the aim.', 'Animated type.', ['animated_type', 'video_9x16'],
        'Най-евтиното запитване рядко е най-изгодното. Ако рецепцията звъни на хора, които не търсят Вашето лечение, цената е в загубено време. Оценяваме кампаниите по записаните и проведените консултации.',
        'Цената на неподходящото запитване', ['Евтиното запитване може да излезе скъпо.', 'Ниската цена на запитване не е цел.'],
        'If we explain the hidden cost of cheap leads, then practice managers will support a quality-first approach.', { p: ['P03', 'P06'], m: ['M01', 'M04'], o: ['O03', 'O05'], aw: [3, 4], also: ['B2B-A04'] }),
    ]),
  angle(6, 'Missed opportunities caused by weak follow-up', 'Not losing the enquiries already paid for',
    'Draw attention to what happens after the enquiry: response time, number of attempts, reminders. Frame it as a system problem, never as blame on reception.',
    'Какво се случва със запитването след първия час?',
    'No blame on staff; no response-time statistics unless sourced and reviewed.', [2, 3], [
      concept('B2B-A06-C01', 'After the first hour', 'Asks what happens to an enquiry that is not answered promptly.', 'Typographic static with a simple clock motif, no countdown.', ['static_4x5', 'animated_type'],
        'Пациентът изпраща запитване, когато въпросът е актуален за него. Ако обаждането закъснее, интересът му може да отслабне. Помагаме на клиниките да въведат ясен ред за отговор и проследяване, без да натоварват допълнително рецепцията.',
        'Запитването не чака', ['Какво се случва със запитването след първия час?', 'Пациентът пише днес. Кога ще му отговорите?'],
        'If we point to response time, then owners will recognise a loss they can fix and ask how.', { p: ['P01', 'P03'], m: ['M01', 'M04'], o: ['O03'], aw: [2, 3] }),
      concept('B2B-A06-C02', 'Follow-up is part of marketing', 'Reframes follow-up, reminders and the booking call as part of acquisition.', 'Carousel of a simple follow-up sequence.', ['carousel', 'educational_graphic'],
        'Маркетингът не свършва със запитването. Обаждане, потвърждение, напомняне преди часа – това е частта, в която интересът се превръща в посещение. При нас проследяването е част от системата.',
        'Проследяването също е маркетинг', ['Маркетингът не свършва със запитването.', 'Рекламата води запитването. Проследяването води пациента.'],
        'If follow-up is presented as part of the system, then clinics will value an integrated partner over an ad-only agency.', { p: ['P07', 'P03'], m: ['M04', 'M01'], o: ['O03', 'O01'], aw: [3], also: ['B2B-A11'] }),
    ]),
  angle(7, 'Treatment-specific landing pages', 'A page that continues the advertisement',
    'Explain why each treatment needs its own page and how the page qualifies and educates before the call.',
    'Едно лечение – една страница.',
    'No conversion-rate claims.', [3, 4], [
      concept('B2B-A07-C01', 'One treatment, one page', 'Contrasts sending traffic to a home page with a dedicated treatment page.', 'Static split: a generic home page versus a focused treatment page, as simple wireframes.', ['static_4x5', 'educational_graphic'],
        'Човек, който е кликнал на реклама за импланти, не търси началната Ви страница. Търси отговор на своя въпрос. Затова за всяко лечение изграждаме отделна страница, която продължава разговора от рекламата.',
        'Едно лечение – една страница', ['Едно лечение – една страница.', 'Началната страница не е целева страница.'],
        'If we explain the role of the page, then clinics sending traffic to their home page will see an immediate improvement to make.', { p: ['P04', 'P06'], m: ['M01'], o: ['O01'], aw: [3, 4] }),
      concept('B2B-A07-C02', 'What the ad promises, the page keeps', 'Message match between advertisement and page, and qualification on the page.', 'Carousel showing an ad and the matching page section.', ['carousel'],
        'Когато рекламата говори за първата консултация, страницата трябва да я описва стъпка по стъпка. Когато обещава яснота за цената – да обяснява от какво зависи тя. Съответствието изгражда доверие още преди обаждането.',
        'Рекламата обещава, страницата изпълнява', ['Рекламата обещава. Страницата изпълнява ли?', 'Доверието започва от съответствието между реклама и страница.'],
        'If we show message match, then marketing-aware clinics will recognise rigour and request a conversation.', { p: ['P01', 'P07'], m: ['M05', 'M01'], o: ['O07'], aw: [3, 4] }),
    ]),
  // Held until the service is live for clients: a concept may describe only what is.
  { ...angle(8, 'AI patient assistants', 'Answering patients when the clinic cannot',
    'Present the text assistant that answers a visitor\'s questions from the clinic\'s approved knowledge and passes consultation requests into the same pipeline. Stress control and limits.',
    'Пациентите питат и в 22:00.',
    'Describe only what is live for the clinic. The assistant does not diagnose or assess suitability, and answers only from approved knowledge. No claims of replacing staff.', [2, 3, 4], [
      concept('B2B-A08-C01', 'Questions at 22:00', 'Patients research in the evening; an assistant can answer basic questions then.', 'Static of a phone with a calm chat exchange in demo text.', ['static_4x5', 'video_9x16'],
        'Част от пациентите търсят информация вечер, когато рецепцията вече не работи. AI асистент на страницата може да отговори на основните въпроси и да приеме заявка за консултация, която екипът Ви да поеме на сутринта.',
        'Отговори и извън работно време', ['Пациентите питат и в 22:00.', 'Кой отговаря на въпросите след края на работния ден?'],
        'If we show the out-of-hours gap, then clinics will see a practical use for an assistant.', { p: ['P09', 'P03'], m: ['M06', 'M04'], o: ['O03'], aw: [2, 3], req: ['ai_assistant_live'] }),
      concept('B2B-A08-C02', 'Only what you approved', 'The safety story: the assistant answers from knowledge approved by the clinic and hands clinical questions to people.', 'Educational graphic: "answers" and "hands over" columns.', ['educational_graphic', 'carousel'],
        'AI асистентът отговаря само с информация, която Вие сте одобрили. Не поставя диагнози, не преценява кой е подходящ за лечение и при клинични въпроси насочва към консултация. Контролът остава във Вашата клиника.',
        'AI асистент под Ваш контрол', ['AI асистент, който казва само одобреното от Вас.', 'Без диагнози. Без импровизации. С Ваше одобрение.'],
        'If we lead with control and limits, then cautious clinicians will consider an assistant.', { p: ['P09', 'P02'], m: ['M06'], o: ['O04', 'O07'], aw: [3, 4], req: ['ai_assistant_live'] }),
    ]), requires: ['ai_assistant_live'] },
  // Held until the service is live for clients: a concept may describe only what is.
  { ...angle(9, 'AI-powered dental marketing and operations', 'Using AI where it removes routine',
    'Explain where AI helps in the agency\'s work for a clinic - drafting, analysis, consistency - and where people decide. Practical, not futuristic.',
    'AI за рутината. Хора за решенията.',
    'No claims of autonomous marketing; AI drafts are reviewed by people; clinical claims are reviewed by clinicians.', [2, 3], [
      concept('B2B-A09-C01', 'AI for routine, people for decisions', 'A clear division of labour.', 'Typographic static, two columns.', ['static_4x5', 'animated_type'],
        'Използваме AI там, където спестява време: за анализ на данни, първи чернови и проверка за последователност. Решенията за послания, оферти и клинични твърдения се вземат от хора и се одобряват от Вас.',
        'AI за рутината, хора за решенията', ['AI за рутината. Хора за решенията.', 'Технологията ускорява. Хората решават.'],
        'If we draw the line between AI and human judgement, then AI-curious clinics will trust the approach.', { p: ['P09', 'P01'], m: ['M06', 'M07'], o: ['O04'], aw: [2, 3], req: ['ai_operations_live'] }),
      concept('B2B-A09-C02', 'Less routine for the front desk', 'How structured tools reduce repetitive tasks around enquiries.', 'Short vertical video or carousel of a day at reception, before and after structure.', ['video_9x16', 'carousel'],
        'Едни и същи въпроси, едни и същи напомняния, едни и същи обаждания. Част от тази рутина може да се поеме от добре настроена система, за да остане на екипа Ви време за пациентите в клиниката.',
        'По-малко рутина за рецепцията', ['Колко от работата на рецепцията е повторение?', 'Повече време за пациентите в клиниката.'],
        'If we speak to reception workload, then practice managers will champion the conversation.', { p: ['P03', 'P09'], m: ['M04', 'M06'], o: ['O03'], aw: [2, 3], req: ['ai_operations_live'], also: ['B2B-A14'] }),
    ]), requires: ['ai_operations_live'] },
  angle(10, 'Transparent reporting', 'Reports a clinic owner can read',
    'Show what our report answers: spend, enquiries, relevance, bookings, attendance, what was learned and what happens next - each rate with its denominator, forecasts labelled as forecasts.',
    'Отчет, който се чете без речник.',
    'Sample reports use demo data only and are labelled as such.', [3, 4], [
      concept('B2B-A10-C01', 'A report without a glossary', 'Promises plain-language reporting.', 'Static of a clean one-page report with demo data, labelled "примерни данни".', ['static_4x5', 'educational_graphic'],
        'Добрият отчет отговаря на прости въпроси: колко е похарчено, колко подходящи запитвания са получени, колко часа са записани и колко пациенти са дошли. Без жаргон и без числа, които нищо не значат за клиниката.',
        'Отчет, който се чете без речник', ['Отчет, който се чете без речник.', 'Девет въпроса, на които отговаря нашият отчет.'],
        'If we show a readable report, then owners frustrated by opaque reporting will request a conversation.', { p: ['P01', 'P08'], m: ['M02'], o: ['O02'], aw: [3, 4] }),
      concept('B2B-A10-C02', 'We also report what did not work', 'Honesty about failed tests as part of reporting.', 'Typographic static.', ['static_1x1', 'animated_type'],
        'Не всеки тест е успешен и това е нормално. В отчетите ни виждате и какво не е проработило, какво сме научили от него и какво предлагаме да направим. Прозрачността включва и неудобните редове.',
        'Отчитаме и това, което не е проработило', ['Показваме и това, което не е проработило.', 'Прозрачността включва и неудобните числа.'],
        'If we promise to report failures, then sceptical clinics will find the claim of transparency believable.', { p: ['P08', 'P01'], m: ['M02', 'M07'], o: ['O02', 'O01'], aw: [3, 4], also: ['B2B-A15'] }),
    ]),
  angle(11, 'Understanding the entire patient journey', 'Seeing the whole path, not one step',
    'Map the journey from first impression to started treatment and show that a weak step anywhere limits everything before it.',
    'От първия клик до първата консултация.',
    'No figures; describe the journey, not results.', [2, 3], [
      concept('B2B-A11-C01', 'From first click to first consultation', 'A journey map seen from the patient\'s side: what they see, read and wait for at each step. B2B-A05-C01 shows the clinic\'s own counting stages; this one shows the experience that produces them.', 'Carousel or educational graphic of the path, each card one moment as the patient lives it.', ['carousel', 'educational_graphic'],
        'Погледнете пътя през очите на пациента: вижда реклама, отваря страницата, оставя запитване, чака обаждане, записва час, идва на консултация. На всяка от тези стъпки той може да се откаже. Затова гледаме на пътя като на едно цяло.',
        'Пътят на пациента като едно цяло', ['От първия клик до първата консултация.', 'Шест стъпки, на всяка от които пациентът може да се откаже.'],
        'If we show the whole journey, then owners will see marketing as a system and enquire about theirs.', { p: ['P01', 'P07'], m: ['M02', 'M01'], o: ['O01'], aw: [2, 3] }),
      concept('B2B-A11-C02', 'Where does your journey leak?', 'A diagnostic invitation.', 'Typographic static.', ['static_4x5'],
        'Ако рекламите Ви носят запитвания, но графикът не се запълва, проблемът вероятно е по-надолу по пътя. Заявете разговор и ще разгледаме заедно къде се губят пациентите.',
        'Къде се губят пациентите?', ['Запитвания има. А пациенти?', 'Къде по пътя се губят Вашите пациенти?'],
        'If we offer a diagnosis rather than a service, then clinics with leaky funnels will respond.', { p: ['P06', 'P07'], m: ['M02', 'M01'], o: ['O01', 'O03'], aw: [3] }),
    ]),
  angle(12, 'Building a credible online presence', 'Looking as good online as in person',
    'Explain that patients check a clinic before they call, and that authentic, consistent presentation supports every campaign.',
    'Пациентът Ви проверява, преди да се обади.',
    'No reputation or review manipulation; no fabricated reviews.', [1, 2, 3], [
      concept('B2B-A12-C01', 'They check before they call', 'Describes the patient\'s research habit and what they look for.', 'Static of a phone showing a clinic profile in demo form.', ['static_4x5', 'video_9x16'],
        'Преди да запише час, пациентът разглежда сайта, профилите и снимките на клиниката. Това, което вижда там, решава дали ще се обади. Помагаме онлайн присъствието Ви да отразява реалното качество на работата Ви.',
        'Първото впечатление е онлайн', ['Пациентът Ви проверява, преди да се обади.', 'Често първата среща с клиниката Ви е на екрана на телефона.'],
        'If we describe the patient\'s checking behaviour, then clinics seeking visibility will see the value of presentation.', { p: ['P05', 'P02'], m: ['M05'], o: ['O06'], aw: [1, 2] }),
      concept('B2B-A12-C02', 'Real beats stock', 'Advocates for the clinic\'s own photographs and people.', 'Split static: a stock image versus a real clinic photograph placeholder.', ['static_1x1', 'static_4x5'],
        'Стоковите снимки с безупречни усмивки не казват нищо за Вашата клиника. Истинският екип, истинският кабинет и истинският начин, по който работите – това изгражда доверие. Показваме Ви такива, каквито сте.',
        'Истинското печели доверие', ['Стоковите усмивки не изграждат доверие.', 'Покажете клиниката си такава, каквато е.'],
        'If we argue for authenticity, then clinicians uneasy about self-promotion will feel comfortable engaging.', { p: ['P02', 'P05'], m: ['M05'], o: ['O07'], aw: [2, 3] }),
    ]),
  angle(13, 'Marketing designed specifically for dentistry', 'Rules and decisions that differ from other sectors',
    'Show that dental advertising has its own constraints (clinical caution, no guarantees, privacy) and that each treatment is a different decision for the patient.',
    'Денталният маркетинг има свои правила.',
    'No legal advice; compliance described as our practice.', [2, 3], [
      concept('B2B-A13-C01', 'Dental advertising has rules', 'Our conservative copy rules as a selling point.', 'Carousel of "we never write" examples.', ['carousel', 'educational_graphic'],
        'Без обещани резултати. Без снимки „преди и след“, за които няма документирано съгласие. Без послания, които намекват нещо за здравето на човека отсреща. Това са наши работни правила, защото репутацията Ви е по-важна от един клик.',
        'Денталният маркетинг има свои правила', ['Денталният маркетинг има свои правила.', 'Какво никога не пишем в реклама на клиника.'],
        'If we show our restraint, then clinicians worried about over-promising will trust us.', { p: ['P02', 'P04'], m: ['M03', 'M05'], o: ['O07'], aw: [2, 3] }),
      concept('B2B-A13-C02', 'Every treatment is a different decision', 'Explains why implants, aligners and check-ups need different strategies.', 'Educational graphic of three treatments with different patient questions.', ['educational_graphic', 'static_4x5'],
        'Решението за профилактичен преглед често се взема бързо. Решението за импланти или ортодонтско лечение може да отнеме месеци. Затова за всяко лечение разработваме отделна стратегия, послания и страница.',
        'Различно лечение, различна стратегия', ['Имплантите не се рекламират като профилактичен преглед.', 'Всяко лечение е различно решение за пациента.'],
        'If we show treatment-level thinking, then specialists will see relevance to their narrow service.', { p: ['P04', 'P01'], m: ['M03', 'M01'], o: ['O01'], aw: [3], also: ['B2B-A07'] }),
    ]),
  angle(14, 'Reducing operational complexity', 'Fewer vendors, tools and loose ends',
    'Present one partner and one system across advertising, pages, enquiries and reporting, so the clinic\'s team is not the integration layer.',
    'Един партньор вместо пет доставчика.',
    'Describe only what the platform actually covers today.', [3, 4], [
      concept('B2B-A14-C01', 'One partner instead of five', 'Counts the usual vendors and offers consolidation.', 'Static with a simple list collapsing into one line.', ['static_4x5', 'animated_type'],
        'Един за рекламите, друг за сайта, трети за формулярите, а отчетите събирате сами. Познато ли Ви е? При нас рекламите, страниците, запитванията и отчетите са в една система с един отговорен екип.',
        'Един партньор, една система', ['Един партньор вместо пет доставчика.', 'Кой свързва всички Ваши маркетингови доставчици? Вие?'],
        'If we name vendor sprawl, then practice managers will see relief and push for a conversation.', { p: ['P03', 'P01'], m: ['M04'], o: ['O03'], aw: [3, 4] }),
      concept('B2B-A14-C02', 'Your team treats; the system keeps order', 'Division of roles between clinic and system.', 'Clinic-neutral illustration or typographic static.', ['static_1x1', 'static_4x5'],
        'Силата на Вашия екип е лечението и грижата за пациентите. Нашата работа е запитванията да са подредени, да не се губят и за всяко от тях да е ясно каква е следващата стъпка.',
        'Вие лекувате. Ние подреждаме.', ['Вие лекувате. Ние подреждаме пътя до кабинета.', 'Подредени запитвания, ясни следващи стъпки.'],
        'If we promise order rather than more work, then stretched teams will be open to change.', { p: ['P03', 'P02'], m: ['M04', 'M01'], o: ['O03'], aw: [3, 4], also: ['B2B-A06'] }),
    ]),
  angle(15, 'Data-driven continuous improvement', 'Marketing that learns from outcomes',
    'Explain how ad performance and actual clinic outcomes feed the next decisions: structured experiments, recorded learnings, no changes for their own sake.',
    'Всеки месец – по-добре информирани решения.',
    'No promised improvement rates; observational results are not called A/B tests.', [3, 4], [
      concept('B2B-A15-C01', 'A decision every month, not just a report', 'Each review ends in a recorded decision and its reason.', 'Typographic static or simple timeline graphic.', ['static_4x5', 'educational_graphic'],
        'Отчетът има смисъл само ако води до решение. Всеки месец разглеждаме заедно данните от рекламите и от Вашия график и записваме какво продължава, какво спира и какво ще тестваме – и защо.',
        'Данни, решение, следваща стъпка', ['Всеки месец – по-добре информирани решения.', 'Отчет без решение е просто таблица.'],
        'If we tie reporting to decisions, then owners will see a managed process rather than a retainer.', { p: ['P01', 'P07'], m: ['M07', 'M02'], o: ['O02'], aw: [3, 4] }),
      concept('B2B-A15-C02', 'Test, learn, keep what works', 'Our testing discipline in three words, including keeping winners.', 'Animated type.', ['animated_type', 'carousel'],
        'Тестваме различни идеи, а не различни цветове на бутона. Записваме хипотезата предварително, оценяваме по реални консултации и пазим това, което работи, докато търсим следващото.',
        'Тестваме идеи, не цветове', ['Тестваме идеи, не цветове на бутони.', 'Хипотеза, тест, извод – и пак отначало.'],
        'If we show testing discipline, then data-minded owners and specialists will see a method worth a conversation.', { p: ['P04', 'P09'], m: ['M07'], o: ['O01'], aw: [3, 4], also: ['B2B-A02'] }),
    ]),
]

export const B2B: SeedPlaybook = {
  treatment: { code: 'B2B', name: 'ClearAdvance B2B', name_bg: 'ClearAdvance за дентални клиники', kind: 'b2b', sort: 900 },
  title: 'ClearAdvance B2B playbook',
  maturity: 'developed',
  sections: {
    overview: 'ClearAdvance advertises to dental clinic owners, dentists, practice managers and specialists. The buyer is a clinician or a manager with little time, usually one disappointing agency experience behind them and a strong sense of professional reputation. What we sell in advertising is a conversation; what we sell in the conversation is a method that follows the patient past the lead.',
    objectives: 'Requested conversations with clinics that fit: a defined treatment focus, capacity to see more patients and a willingness to answer enquiries properly. Judged on conversations held and clients started, not on form submissions.',
    restrictions: 'No invented case studies, client names, numbers, years of experience or guarantees. No promises of patient volume or return. Capabilities are described only as they are live. No disparagement of named competitors. Concepts that need proof carry requires: case_studies and wait for a documented, consented case.',
    landing_page: 'One page for clinics: the problem in their words, the six-stage method, what working together looks like month by month, a sample report with demo data, who they will speak to, and one form: request a conversation.',
    qualification: 'Clinic or individual practitioner; location; treatments they want to grow; whether they advertise now; who answers enquiries; approximate monthly budget as a range they choose. Fit is decided in the conversation.',
    metrics: 'Conversations requested, conversations held (share of requested), proposals sent (share of held), clients started (share of proposals). Small numbers: read over quarters and never as rates on fewer than a meaningful count.',
    testing_priorities: 'Which angles bring conversations with fitting clinics: leads versus patients, follow-up, transparent reporting and dental-specific rules are the first to test. Then formats (typographic versus carousel versus short video).',
    copy_guidance: 'Bulgarian in the polite form, with Вие, Ви, Вас and Ваш capitalised throughout, as in direct professional address; concrete and respectful. Speak as one professional to another, but the agency is not a dental practice: never call clinicians "колеги". The fixed call to action „Заяви разговор с нас“ is the one informal singular line and is kept as supplied. Use Bulgarian platform terms (популяризирана публикация, показвания, целева страница) rather than anglicisms (бустнат пост, импресии, лендинг). Use the clinic\'s vocabulary (първичен преглед, консултация, график, рецепция). One idea per advertisement. No agency clichés ("360°", "растеж", "резултати"), no English jargon where a Bulgarian word exists. The call to action is always „Заяви разговор с нас“.',
    visual_guidance: 'Typography-led, calm, in the ClearAdvance palette. Real product screens with demo data where a screen helps. No stock dentists, no charts invented for decoration.',
    campaign: 'One Meta campaign with the leads objective to the B2B page, national or regional targeting, broad audience with professional-interest signals only as far as the platform permits, several distinct concepts sized to budget. No retargeting of clinic patients, ever.',
  },
  items,
  angles,
}

# Marketing director's guide

For the person who runs marketing day to day. No engineering here.

## The seven words

They mean different things and the system keeps them apart. Most confusion about "what
have we tested" is one of these being used for another.

| Word | What it is | Example |
|---|---|---|
| **Angle** | The strategic reason a patient may engage | INV-A04 Digital technology and treatment planning |
| **Concept** | One specific creative idea expressing an angle | "The scan, explained in 20 seconds" |
| **Hook** | The opening message of a concept | „Дигитално планиране. По-информирано решение.“ |
| **Brief** | An execution: one concept, hook, format and offer, for one client | `CA_SNAP_INV_A04_C02_H03_STATIC45_V01` |
| **Asset** | A file: an image or a video | the PNG that came out of Higgsfield |
| **Ad** | The published thing in Meta that carries an asset | the ad with a Meta ad id |
| **Experiment** | The structured evaluation of one or more of the above | "Does the scan concept bring qualified enquiries?" |

## Three statuses, never one

Every concept, for every client, has three separate answers. You do not set them; they
follow from the records.

- **Operational** - what is being done: not planned, planned, brief created, in
  production, awaiting review, approved, ready to publish, published, active delivery,
  paused, archived.
- **Evidence** - what testing has shown: untested, insufficient data, inconclusive,
  promising, validated, unsuccessful, needs retesting.
- **Applicability** - whether it suits this clinic: applicable, requires review, not
  applicable.

Two things people get wrong, which the system will not let you get wrong:

- A creative that was **generated** is "in production". It is not being tested.
- An ad that is **published** is not "active delivery" until delivery has actually been
  seen. Meta can publish an ad and never show it.

## Your day

Open **My work**. It has today's priorities, what to produce, what to review, upcoming
launches, and the week's rhythm. **Command Centre** is the same picture for the whole
agency.

The weekly rhythm is a default, not an order:

| Day | Focus |
|---|---|
| Monday | Campaign and CRM performance review |
| Tuesday | Market and patient-motivation research |
| Wednesday | Concept, hook and offer development |
| Thursday | Creative production and quality assurance |
| Friday | Justified experiment launches and client updates |
| Daily | Delivery, tracking, lead response, urgent issues |
| Monthly | Treatment outcomes, acquisition economics, strategy review |

Do not change a campaign because a task exists. Change it because the evidence says so.

## Making a creative, start to finish

1. **Creative studio.** Choose the client and treatment, then the angle and the concept.
   The studio shows whether the concept applies to this client; if it says "requires
   review: needs verified financing terms", that fact has to be confirmed with the clinic
   first (client page → Profile → verified facts).
2. Choose the persona, awareness level, objection, offer, hook, format and call to
   action. Only approved offers can be used.
3. Read the **diversity check**. It compares your choice with what this client already
   has and tells you whether it is a new idea or a variation of an existing one. Two
   creatives that differ only in format are a variation. It is our own check; it does not
   know how Meta groups creatives.
4. **Generate the brief.** You never retype brand instructions: the brief pulls the
   client's brand, approved claims and prohibited claims.
5. Edit it if needed. Each edit is a new version; nothing is lost.
6. **Copy or download the production prompt** and generate the creative in Higgsfield
   (link on the brief page). Higgsfield is not connected by API; this step is by hand.
7. **Upload the result** on the brief page. It inherits the concept, angle, hook and name.
8. **Review.** Go through the compliance checklist on the asset page. Confirm usage
   rights. A patient's image needs a consent reference. Then send for review.
9. A strategist or director **approves**, then marks it **ready to publish**.
10. Publish it in Meta Ads Manager, using the recommended name. Then on the campaign page
    **add the ad**, choose the asset, and paste the Meta ad id.

From here the matrix updates itself.

## Reading the coverage matrix

Rows are angles; open one to see its concepts. Columns are clients. Each cell shows the
operational and evidence status and how many creatives, delivering ads and completed
experiments stand behind it.

Use the view presets: **untested**, **in production**, **testing now**, **promising**,
**validated**, **unsuccessful**, **needs retesting**. "What have we never tried for
Diamond Clinic" is the *untested* view filtered to that client.

## Running an experiment

Every experiment needs a hypothesis, one primary metric, a review date and a decision
rule written before it starts.

Say honestly what kind of test it is. Several ads in one Meta ad set is an
**observational** test: Meta decides who sees which ad, so a difference between them is
not a measured effect of the creative. A **controlled** test splits the audience
deliberately. The system labels which is which and words its conclusions accordingly.

When the review date comes, a task appears. Open the experiment: it shows delivery and
what happened to those enquiries in the CRM, suggests an evidence status with its
reasons and limitations, and you record the evaluation. "Inconclusive" and "insufficient
data" are proper results. A small sample is not a winner.

The learning you write becomes an **observation**. It becomes part of the master method
only when someone with that permission approves it.

## Reading performance

- Delivery (spend, impressions, clicks) is counted by the day it happened.
- Outcomes (enquiries, qualified, booked, attended, accepted) are counted for the
  enquiries that **arrived** in the period, whenever their outcome was recorded. A recent
  period always looks worse at the late stages than it will in a month.
- Judge on **cost per qualified enquiry** and **cost per booked consultation**. Cost per
  enquiry alone rewards cheap, poor enquiries.
- "Unattributed" enquiries are ones the landing page did not tag with a campaign or ad.
  They are not assigned to anything. If the number is large, fix the tagging.

Where the funnel loses most tells you where to look:

| Symptom | Look at |
|---|---|
| Little delivery | Delivery itself, before judging the creative |
| Cheap enquiries, few qualify | Message, offer, qualification |
| Good enquiries, few bookings | Follow-up speed and persistence |
| Bookings, poor attendance | Reminders and expectations |
| Attendance, few treatments | Offer alignment, suitability, the consultation |

## What needs someone else

| You can | A strategist or director | Director or owner |
|---|---|---|
| Create and edit briefs, assets, campaigns, experiments, tasks, research | Approve offers, briefs, assets, campaign plans, reports | Publish a playbook version, approve master knowledge and learnings, change settings |

## What the system will never do

Publish an ad. Change a budget. Send a report or a message to anyone. Send anything about
a patient to Meta. Approve its own suggestions. Those are people's decisions.

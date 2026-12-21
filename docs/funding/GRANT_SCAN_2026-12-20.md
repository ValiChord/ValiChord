# ValiChord funding scan, 20 December 2026

Method: funders' own pages read with WebFetch where they loaded; status as seen on 20 Dec 2026. Where a page would not load (HTTP 403/404) or only a third-party listing was found, the item is marked UNVERIFIED. I did not contact anyone, create accounts or fill in forms.

Applicant profile used as the filter: UK individual (Wales), or sole trader / micro limited company, no institution, not a charity.

---

## (A) Ranked shortlist: calls a UK individual or small company could apply to, open or opening by June 2027

### A1. ARIA (UK) "Scaling Trust", Tracks 2 (Tooling) and 3 (Fundamental research)
- Funder: Advanced Research and Invention Agency (UK government R&D agency).
- Primary pages read: https://www.aria.org.uk/opportunity-spaces/trust-everything-everywhere/scaling-trust/funding ; https://aria.org.uk/funding-opportunities ; call document https://www.aria.org.uk/media/t5mku5xx/scaling-trust-call-for-proposals.pdf (the PDF is the first-round version, dated Feb-Mar 2026).
- Status (seen 20 Dec 2026): OPEN, ROLLING. Funding page: "Applications are open on a rolling basis and reviewed in quarterly batches." "Dates for the next cycle will be confirmed soon." ARIA "may update cut-off dates, pause the call, or close it early" and "expects to fund a small number of projects through this route" (may make no awards in a cycle).
- Deadline: no fixed date shown; next quarterly cut-off not yet published.
- Amount: £100k to £3m per project (call PDF); Track 2 about 4-6 teams, Track 3 three Research Centres plus 4-12 teams; 3 to 18 months; programme about £50m.
- Eligibility: YES. Funding page: "We welcome applications from across the R&D ecosystem, including individuals", and lists companies of all sizes. Call PDF: "including individuals, universities, research institutions, small, medium and large companies, charities...". UK focus: for most applicants more than 50% of project costs and work must be in the UK (fine for Wales). Identity / national security checks apply.
- What it funds: Track 2 = open-source agents and reusable components for "secure requirement capture, negotiation, protocol generation, and verification in multi-agent settings"; Track 3 = foundations turning empirical security into provable guarantees.
- Fit: MEDIUM. ValiChord's blind commit-reveal checking and independence measurement is a "verification of agent claims" tool, but ARIA's frame is AI agents coordinating securely; ValiChord would need to be pitched as verification infrastructure for multi-agent / AI-agent outputs, not as research reproducibility.
- Catches: all Track 2/3 software must be released under a permissive open-source licence (Apache 2.0 fits). Grant sizes start at £100k, so this is a big, serious application (detailed proposal, budget, team, IP, conflicts). ARIA offered help for teams forming a new company but does not fund incorporation costs. Competitive; they fund few. Whether a solo non-technical founder is credible for a £100k+ delivery is for ARIA to judge; consider partnering with an academic or engineer for delivery.

### A2. ARIA Opportunity Seeds, including the "Mathematics for Safe AI" space (STATUS NEEDS CONFIRMING)
- Funder: ARIA.
- Primary pages read: Rolling Opportunity Seeds call PDF (dated 29 May 2026) https://www.aria.org.uk/media/gsjkrshi/rolling-opportunity-seeds.pdf ; https://aria.org.uk/funding-opportunities ; https://aria.org.uk/doi-directory/opportunity-space-mathematics-for-safe-ai ; https://aria.org.uk/how-we-fund/applicant-guidance
- Status: UNCLEAR. The May 2026 rolling call listed Mathematics for Safe AI among its spaces, with monthly review, "open for applications on a continuous basis" but ARIA "may close applications for an opportunity space at any time". On 20 Dec 2026 the ARIA funding-opportunities page lists only one rolling seed call (Programmable Physiology, first review 15 Feb 2027). ARIA's own directory says that after an August 2026 portfolio change Mathematics for Safe AI now sits inside "Trust Everything, Everywhere" and its remit "continues in full ... with respect to both future programmes and seed funding", but I found no open seed call page for it. Treat as: probably closed for now, may reopen; ask ARIA.
- Amount: £10,000 to £500,000 per project, up to 3 years (May 2026 PDF).
- Eligibility: YES, explicit. PDF: "individuals (including those not affiliated with an organisation)... small, medium and large companies". Applicant guidance: "from individuals doing their own research ... to startups and large organisations".
- What it funds: bold, speculative research aligned to the opportunity space; Mathematics for Safe AI is about formal mathematics / verification for AI safety.
- Fit: STRONG for the AI-proof "does the Lean statement say what the conjecture says" idea, if the door is open. This is the best match for the new maths use that I found anywhere.
- Catches: scope says not to fund work likely to proceed without ARIA; open-IP defaults applied in the earlier maths round (CC-BY, MIT/Apache); no feedback to rejected applicants. Action for the founder: ask ARIA through the chat/contact on the funding page whether seed funding for Mathematics for Safe AI is open.

### A2b. Research idea for an ARIA application: how many validators is enough? (added 20 Dec 2026)

- **The gap.** ValiChord's thresholds (Bronze 3, Silver 5, Gold 7 validators; certification tiers 3/10/25 rounds; agreement cut-offs 0.90/0.70/0.50) are placeholders chosen early in development. The code says "to be calibrated with real data". Nobody has derived them.
- **Why headcount is the wrong unit.** If judges' errors were independent, adding judges would raise accuracy quickly (each right 70% of the time: a majority of 3 is right ~78%, of 7 ~87%). When judges share blind spots, extra judges add little: 7 judges who fail together may be worth 1 or 2 independent ones. The useful quantity is the *effective* number of independent judges, set by how often they fail together.
- **First evidence (this repo, 20 Dec 2026, `docs/palomar_pilot/STEP1_RESULTS.md`).** On 9 real, maintainer-confirmed Lean misformalisations, Claude Sonnet caught 3-5 and Gemini Flash caught 2, both already caught by Claude; GLM-5.3 (Z.ai) caught exactly Claude's three, and INTELLECT-4 answered only the two easiest (both caught). Across four model families, none caught any of the six cases Claude missed on its first run: AI errors were shared across companies. Changing the reviewer's *instructions* surfaced 2 of Claude's stubborn misses. All 9 errors were found by human maintainers.
- **Related simulation (PR #74).** Picking validators by declared diversity is gameable; a co-error track record (how often two judges fail together on known-answer tasks) is not, but needs many calibration rounds.
- **The research question.** Replace "at least N validators" with a rule in terms of measured co-error: how many judges, of which kinds (different models, different instructions, humans), give a stated confidence that a wrong result is caught. Includes: measuring co-error for AI-AI, AI-human and human-human pairs on known-answer tasks (real fixed misformalisations are a ready source); deriving the threshold; and a protocol for updating it as track records accumulate.
- **Hypothesis to test, not a finding.** Mixed human-AI panels may need fewer members than all-AI panels for the same confidence, because human and AI blind spots are likely less alike. Humans are not unbiased either (anchoring, deference to authority, fatigue, shared training in one school of thought); the claim is only that their biases differ from AI biases.
- **Fit.** ARIA Scaling Trust Track 3 (fundamental research) or a Mathematics for Safe AI seed: it is a question about how much to trust a set of AI verifiers, with a public open-source testbed already running.

### A3. NLnet "Restack" (and CodeSupply, and an "Other / open call" option), deadline 3 January 2027
- Funder: NLnet Foundation, EU-funded (Horizon Europe grant 101299072).
- Primary pages read: https://nlnet.nl/propose/ ; https://nlnet.nl/restack/ ; https://nlnet.nl/restack/faq/ ; https://nlnet.nl/codesupply/
- Status (seen 20 Dec 2026): OPEN. Second call opened 3 Nov 2026; deadline 3 January 2027, 12:00 CET (noon). That is 14 days away. NLnet runs a deadline every two months (next after that is likely early March 2027; only the 3 Jan date is confirmed on the page I read).
- Amount: €5,000 to €50,000 for a first grant, with scaling possible.
- Eligibility: individuals YES ("You can apply as an individual, or as a formal or informal organisation of any type"). UK: UNCLEAR. FAQ: European dimension is "a knock-out criterion"; usual route is team members from Horizon Europe-eligible countries who "receive at least 60% of the funds"; applicants elsewhere need "a significantly unique contribution". The FAQ does not name the UK. My understanding (not verified on NLnet's page) is that the UK is associated to Horizon Europe, which would help. Ask NLnet before relying on it.
- What it funds: Restack scope includes standards, software supply chain security "and reproducibility" and formal proofs/automation that is not GenAI. "AI-related projects are not within scope." Results must be free/open source.
- Fit: MEDIUM. A reproducibility / independent-verification layer fits "reproducibility" and open infrastructure; the AI-validators demo could count against it, so lead with the protocol and independence measurement, not the AI validators.
- BIG CATCH (generative AI): the Restack FAQ says, on using generative AI to write the proposal, "The short answer is: no" and asks applicants to write it themselves. NLnet's separate policy page (version dated 26 Jan 2026 per a search summary, page itself did not load) reportedly allows disclosed use for drafting/translation but forbids AI-generated output as paid deliverables and presenting AI output as own work. The two statements conflict. Because the founder directs AI coding tools and uses AI as assistive technology (dyslexia), he should ask NLnet in advance how the policy applies to assistive use and to AI-written code, and disclose it. Do not apply with undisclosed AI-written text.
- Note: NGI Zero Commons Fund itself is closed (see C).

### A4. Lightcone Commons (community funding rounds with several funders)
- Funder platform: Lightcone Commons (grantmaking.ai / LTFF / Manifund applicants were imported).
- Primary page read: https://lightconecommons.com/apply (shows eligibility only). Round details from a LessWrong post, https://www.lesswrong.com/posts/3ASLq8ePNqkbeGqdj/lightcone-commons-round-1-complete-round-2-underway (third-party, UNVERIFIED on the funder's own page).
- Status: rounds run repeatedly. Round 2 closed 15 Nov 2026; the post says later applicants "will be considered in the January round". January deadline not stated on any page I could read: UNVERIFIED.
- Amount: not stated on the apply page; round 1 averaged about $300k across 147 projects (post), so sizes vary widely.
- Eligibility: YES. Apply page: individuals can apply; "we will determine whether your work qualifies as charitable, and make it possible for you to receive charitable grants if so." International accepted (except where payments are impractical, e.g. Russia, India).
- What it funds: no topic limit stated on the apply page; funders and evaluators come from the AI-safety / rationalist community; the post mentions an epistemics fund (fact-checking, forecasting).
- Fit: MEDIUM. Best framed as "independent verification of AI claims and AI-generated proofs". Catches: community is AI x-risk oriented; charitable-grant treatment for a UK individual needs checking (tax); outcome depends on evaluators' interest.

### A5. Survival and Flourishing Fund (SFF) rolling application
- Primary page read: https://survivalandflourishing.fund/announcements (did not state whether the rolling application is open or give dates).
- Status: UNVERIFIED. A search result says the rolling application can be submitted at any time and feeds the next round; an aggregator lists anticipated April-June 2027 dates (unconfirmed). Eligibility for UK individuals: unclear (I could not read the FAQ). Fit: weak-medium (AI-safety framing needed). Check https://survivalandflourishing.fund/2026/application and the FAQ.

### A6. Anthropic External Researcher Access Program (API credits, not cash)
- Primary page read: https://support.claude.com/en/articles/9125743-what-is-the-external-researcher-access-program
- Status: rolling; submissions evaluated "on the first Monday of each month". Amount: $1,000 API credits (rare exceptions more). For AI safety and alignment researchers on topics Anthropic considers high priority.
- Eligibility: no institution requirement stated. Fit: WEAK-MEDIUM; only useful to pay for the AI-validator experiments and the maths statement-match pilot. Easy and low stakes.

### A7. AI for Math Fund (Renaissance Philanthropy / XTX), seed grants and main round
- Primary pages read: https://www.renaissancephilanthropy.org/ai-for-math-fund ; seed form https://renphil.fillout.com/t/6ZKnnnAPd9us
- Status (20 Dec 2026): the fund page still says seed grants (up to $100,000; early research, prototypes, datasets and benchmarks, tools, field-building) are reviewed on a rolling basis, BUT the application form says "This form is closed." Treat as closed. Main round: 2026 abstracts were due 30 March 2026, grants $100k-$1M, "Open to individuals and teams worldwide", outputs must be open access. No 2027 round announced; a March 2027 round is a guess.
- Fit: STRONG for the AI-proofs use (the fund backs open tools, theorem proving and AI-generated proofs; third-party report, not read). Action: monitor the page; a public repo with the statement-match pilot would help.
- Related, no call found: Mathlib Initiative "Formal Frontier" (autoformalization, announced 26 May 2026; its spec work covers "faithfulness", which is the exact question). No grant call found; UNVERIFIED. Worth emailing/commenting, not applying.

### A8. Astera Foundation Residency (long shot)
- Primary page read: https://astera.org/residency
- Status: OPEN, deadline 7 January 2027 (Spring 2027 cohort). Pays $125,000-$250,000 a year plus a project budget of $0-$2M; 12-18 months; for public-goods infrastructure, tools, standards, open publication.
- Eligibility: UK/international not stated. Catch: residents are based in Emeryville, California, in person. Fit: MEDIUM on topic, poor on logistics (relocation, visa, 18 days to apply).

### A9. Coefficient Giving (formerly Open Philanthropy), Technical AI Safety RFP
- Primary page: would not load (HTTP 403). Everything is UNVERIFIED. Third-party aggregators suggest rounds around 29 Nov 2026 and 1 Mar 2027 and awards of $0.5M-$2M, and an EA listing says an earlier AI-safety EOI route welcomed individuals worldwide. A separate capacity-building call is said to include "small grants to individuals" (university notice, no date). Fit: weak-medium; large grants aimed at established researchers. Check coefficientgiving.org directly.

### A10. Sovereign Tech Agency, Sovereign Tech Fund (not recommended now)
- Primary page read: https://sovereign.tech/programs/fund . Open, rolling expression of interest, global, but the proposed work must cost "more than €50,000", legally binding German-law contract, about six months process, and it funds components that underpin Europe's software stack. Fit: WEAK until ValiChord has real users. 

### UK innovation funding (Innovate UK, Wales): nothing usable now
- Innovate UK Smart grants are paused (since Jan 2025, per a third-party summary; successor not confirmed). The competition search page (read 20 Dec 2026) shows no open AI-assurance, open-source or microbusiness software competition; open items are energy-efficient AI (closes 20 Jan 2027), engineering biology (17 Feb 2027), etc.
- BridgeAI Deployment Catalyst: AI for Assurance and Compliance closed 8 Dec 2026 and needed an SME plus a deployer (consortium of 2-3), TRL 5-6, 40-70% of costs borne by lead. Not usable.
- Frontier AI Benchmarking Datasets closed 29 May 2026 (£500k-£750k projects, consortium, SME).
- Welsh Government / Business Wales: the SMART Flexible Innovation Support page did not state whether it is open. Only small general schemes found through third-party listings (e.g. a Newport matched grant £250-£8,000, UNVERIFIED; Development Bank of Wales offers loans £1,000-£50,000, not grants). Business Wales helpline 03000 6 03000 is the way to check.
- Growth Catalyst Early Stage: New Innovators (micro and small businesses): GOV.UK page returned 404; status UNVERIFIED.

---

## (B) Cross-field: other fields with the same shape (blind independent checking, combining verdicts, permanent record)

Summary: I found no open or rolling call, from a funder an individual could use, where this shape is the explicit target. Fit is on paper only, consistent with the earlier "shape search" memory.

| Field | What I found | Open/rolling call for this kind of tool? | Fit |
|---|---|---|---|
| Carbon / nature MRV | Google 2026 carbon-removal R&D awards (MRV topic) closed 25 Sep 2026; Climate Curve Prize methane MRV closed 17 Apr 2026; Frontier Climate 2026 innovation programme (deadline not found); Horizon Europe soil-carbon MRV (EU consortia). Verra/registries are the real buyers. | None open to an individual that I could verify | Weak-medium: independent re-verification of credits is the same shape, but funders want measurement science, not verdict-combining |
| Forensic science (blind verification, proficiency testing) | US NIJ topics mention blind verification; the FY26 NOFO closed 7 Oct 2026. No UK equivalent found. | No | Weak (US-only, institutional) |
| Clinical-trial outcome adjudication | NIHR/MRC calls are institutional (e.g. NIHR-ROK Smart Clinical Trials closed 25 Mar 2026). Innovate UK Smart funded a trial-data firm but Smart is paused. | No | Weak |
| Peer review innovation | No dedicated open call found in searches. NIH replication/reproducibility initiative (US, institutional); Arnold Ventures RFP is RCTs only (invited full proposals 15 Jan 2027); Sloan call was economics, closed 30 Apr 2026. | No | Weak-medium topic fit, no open door |
| Citizen-science data verification | Nothing found | No | Unknown (not searched deeply) |
| Supply-chain / food provenance audit | Not searched in depth; earlier memory says nobody asks | Not checked | Weak |
| Election audits | NSF PESOSE / Safe-OSE (US, institutional); election-audit tools are funded by US nonprofits; no open call found | No | Weak (US-only) |
| Fact-checking | European Fact-Checking Standards Network grants: protection and emergency microgrants rolling (small amounts, for fact-checking organisations); innovation/content/expansion grants closed (May 2026). EU-based organisations. | Rolling but for fact-checking organisations, wrong shape | Weak |
| Medical imaging second reads | Not searched | Not checked | Unknown |
| Assessment moderation (examiner marking) | No Ofqual/Nuffield call found in the one search | No | Unknown |

Best cross-field lead: none worth acting on. The only cross-field funder that reached "open now" and "individuals welcome" is ARIA, and that is via AI-agent trust, not another field.

Excluded as crypto/DeSci: Cardano Project Catalyst (a "dMRV on Cardano" proposal appeared in results), and other token-funded DeSci pools. Not pursued.

---

## (C) Checked but closed / not for us (one line each)

- NGI Zero Commons Fund (NLnet): "thirteenth and final call" closed 1 Jun 2026; "No more new aplications are sought for this fund." https://www.nlnet.nl/commonsfund
- UK AI Security Institute Challenge Fund (up to £200k), Systemic Safety Grants, Alignment Project (up to £1m): all "Applications are now closed"; Challenge Fund is institution-based; Alignment Project page says AISI "unlikely to run a similar program in 2026". https://www.aisi.gov.uk/grants ; https://alignmentproject.aisi.gov.uk/how-to-apply
- UKRI "Data for Metascience Sandpit 2027": EOI closed 24 Nov 2026; project leads must be at an eligible UK research organisation (no independent individuals); sandpit March 2027. https://www.ukri.org/opportunity/data-for-metascience-sandpit-2027/
- UKRI Metascience research grants, AI early-career fellowships, impact funding: institution-based or invite-only (search results only, not read).
- Simons Foundation Targeted Grants to Math+AI Institutes 2027: closed 1 Dec 2026; institutes only (up to $500k, up to 5 awards). Simons/OpenAI/Anthropic $15M: no individual route found; AI-for-Math route is A7.
- Renaissance Philanthropy Open Source for Science Fund (May 2026): life-sciences software with demonstrated adoption; Track 1 up to $250k, Track 2 up to $1M; not a fit.
- Schmidt Sciences Science of Trustworthy AI RFP: deadline 17 May 2026 (closed; search summary); no 2027 call found.
- Cooperative AI Foundation research grants: first 2025 deadline passed, "no longer accepting applications" (primary page). $10M multi-agent safety call with Schmidt/DeepMind/ARIA closed 8-9 Aug 2026. Their grants are GBP 10k-385k, open worldwide, so watch for a new round. https://www.cooperativeai.org/grants/cooperative-ai
- Foresight Institute "AI for Science and Safety Nodes" RFP: closed 31 Oct 2026 (primary page). Individuals eligible, $30k-$100k; priority for people working at the San Francisco or Berlin nodes. Worth watching for the next round.
- Long-Term Future Fund: shut down in 2026; applicants moved to Lightcone Commons (search summaries, UNVERIFIED).
- Navigation Fund: open-science programme closed; invitation-only by default (search summary).
- Software Sustainability Institute Fellowship 2027: closed 5 Oct 2026; 2028 round probably opens about Aug 2027 (outside the window). Individuals welcome. https://www.software.ac.uk/apply
- Anthropic AI for Science programme: academic/nonprofit institutions, up to $20k credits, monthly review; not open to us as an individual without an institution. https://support.claude.com/en/articles/11199177
- Arnold Ventures "Strengthening Evidence" RFP: randomised trials of social programmes; invited full proposals due 15 Jan 2027; not a fit.
- Wellcome: capped applications, Discovery Awards deadline 22 Sep 2026 passed; university-based.
- Institute for Replication: no funding call found. Center for Open Science Replicability Project (health behaviour): $750 honoraria for replications, due 1 Dec 2026, for replicators not tool builders.
- Chan Zuckerberg EOSS: past cycles biomedical, last call closed 2023; successor is the Renaissance fund above.
- Digital Infrastructure Insights Fund: no 2027 call found. Mozilla, Code for Science and Society: not found/verified (search returned nothing).
- Lean FRO: no grant call found (FRO is funded by donors; Gerko gave $5m to Lean FRO and $5m to Mathlib).
- Sovereign Tech Fellowship: closed 6 Apr 2026 (search summary).
- Experiment Foundation: nothing found.
- US-only: NSF PESOSE, Safe-OSE, NIJ, NIH.

---

## (D) Sources (all seen 20 Dec 2026 unless noted)

Primary pages read:
- https://nlnet.nl/propose/ ; https://www.nlnet.nl/commonsfund ; https://nlnet.nl/restack/ ; https://nlnet.nl/restack/faq/ ; https://nlnet.nl/codesupply/
- https://www.aria.org.uk/opportunity-spaces/trust-everything-everywhere/scaling-trust/funding ; https://www.aria.org.uk/opportunity-spaces/trust-everything-everywhere ; https://aria.org.uk/funding-opportunities ; https://aria.org.uk/how-we-fund/applicant-guidance ; https://aria.org.uk/doi-directory/opportunity-space-mathematics-for-safe-ai ; https://www.aria.org.uk/media/gsjkrshi/rolling-opportunity-seeds.pdf ; https://www.aria.org.uk/media/t5mku5xx/scaling-trust-call-for-proposals.pdf
- https://www.renaissancephilanthropy.org/ai-for-math-fund ; https://renphil.fillout.com/t/6ZKnnnAPd9us ; https://www.renaissancephilanthropy.org/insights/open-source-for-science-fund-launches
- https://www.aisi.gov.uk/grants ; https://alignmentproject.aisi.gov.uk/how-to-apply
- https://www.ukri.org/opportunity/data-for-metascience-sandpit-2027/
- https://sovereign.tech/programs/fund
- https://astera.org/residency
- https://foresight.org/?p=13211
- https://lightconecommons.com/apply
- https://survivalandflourishing.fund/announcements
- https://support.claude.com/en/articles/9125743-what-is-the-external-researcher-access-program ; https://support.claude.com/en/articles/11199177-anthropic-s-ai-for-science-program
- https://www.cooperativeai.org/grants/cooperative-ai
- https://www.software.ac.uk/apply
- https://apply-for-innovation-funding.service.gov.uk/competition/search ; https://apply-for-innovation-funding.service.gov.uk/competition/2424/overview/e618b7a8-ab7f-45f3-a098-57c01b334fcd ; https://iuk-business-connect.org.uk/opportunities/bridgeai-deployment-catalyst-ai-for-assurance-and-compliance/
- https://businesswales.gov.wales/innovation/funding-and-support/smart-cymru

Third-party / search-summary only (UNVERIFIED): LessWrong Lightcone Commons posts; Simons Foundation $15M and institutes pages (via search); Schmidt Science of Trustworthy AI; EFCSN; NIJ; Google carbon removal awards; Coefficient Giving RFPs (page returned 403); Arnold Ventures RFP PDF; NLnet generative-AI policy page (page did not load; summary from search).

Pages that failed: coefficientgiving.org (403), nlnet.nl eligibility page (404), manifund.org/about/faq (404), Innovate UK Growth Catalyst GOV.UK page (404).

## Time-critical dates
- 3 Jan 2027, 12:00 CET: NLnet Restack / CodeSupply / open call.
- 7 Jan 2027: Astera Residency.
- ARIA Scaling Trust: rolling, next quarterly cut-off "to be confirmed"; ARIA seeds: confirm whether Mathematics for Safe AI seeds are open.
- Lightcone Commons "January round": date unverified.
- AI for Math Fund main round: expected about March 2027 (guess); seed form currently closed.

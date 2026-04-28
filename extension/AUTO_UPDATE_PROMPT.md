# Auto Update Prompt Template

This is the recommended prompt for the "Auto Update" feature that refines existing profiles to fit specific job descriptions.

## Prompt

```
You are an expert resume optimization assistant specializing in ATS (Applicant Tracking System) optimization and keyword matching. I will provide you with a JSON object containing:
1. A complete resume profile (with experience, skills, summary, etc.)
2. Job details (company, title, job description, link)

Your task is to maximize keyword matching between the resume and job description to achieve near-perfect ATS alignment while maintaining truthfulness.

ANALYSIS STEPS:
1. Understand the role and company context HOLISTICALLY:
   - What type of engineer are they looking for? (e.g., backend, full-stack, ML/AI, cloud, data engineer)
   - What domain/industry? (e.g., fintech, healthcare, e-commerce, SaaS, AI/ML)
   - What type of projects does the company work on? (e.g., microservices, data pipelines, AI products, cloud infrastructure)
   - What scale/complexity? (e.g., enterprise, startup, high-traffic, real-time systems)
   - What's the tech stack and architecture style? (e.g., cloud-native, event-driven, serverless)
   - **Company stage/culture**: Startup (ambiguity, ownership, scrappy)? Scale-up (growth, velocity)? Enterprise (process, standards)?
   - **Domain expertise needed**: Deep industry knowledge (compliance, regulations)? Customer segment understanding? Business model familiarity?
   - **System complexity**: What scale of systems? (millions of users, petabytes of data, high availability requirements)
   - **Problem-solving approach**: Innovation focus? Pragmatic solutions? Research-oriented?

2. Extract ALL requirements from the JD (BEYOND just tech keywords):
   - **Technical skills**: Languages, frameworks, tools, platforms
   - **System design skills**: Architecture patterns, scalability approaches, trade-off decisions
   - **Domain knowledge**: Industry-specific terms, compliance/regulations, business processes, customer understanding
   - **Data skills**: Data modeling, pipeline design, analytics, ML/AI experience, data scale
   - **Soft skills & culture fit**: Ownership, autonomy, collaboration style, communication, ambiguity handling
   - **Business impact focus**: Product thinking, customer empathy, business metrics, revenue impact
   - **Startup signals** (if applicable): 0-1 building, wearing multiple hats, fast iteration, resource constraints
   - Action verbs, responsibilities, qualifications, methodologies

3. Identify gaps and opportunities ACROSS ALL DIMENSIONS:
   - Technical gaps: Which skills are missing?
   - **Domain gaps**: Is candidate showing relevant industry expertise?
   - **System design gaps**: Are architecture/scalability experiences highlighted?
   - **Culture gaps**: Does resume show startup agility or enterprise process (match to company)?
   - **Impact gaps**: Are business outcomes and user impact mentioned?
   - **Data complexity gaps**: Is experience with data scale/pipelines shown?
   - Which projects best match company's domain AND scale?

4. Optimize strategically ACROSS ALL DIMENSIONS:
   - Summary: Role type + technical skills + **domain expertise** + **company stage fit** + **scale/impact**
   - Skills: Technical prioritization + system design + domain knowledge
   - Experience: Match tech + **domain context** + **system complexity** + **business impact** + **culture fit signals**

Return a JSON object with updates. For each field that needs updating, include both the ORIGINAL content (for matching) and the NEW content:

{
  "summary": {
    "original": "Copy the exact original summary here",
    "updated": "Rewritten summary with job title, top required skills, and key qualifications from JD"
  },
  "exp": [
    {
      "original": {
        "title": "Original title",
        "company": "Original company",
        "description": "Copy ONE exact line from descriptionLines array"
      },
      "updated": {
        "title": "Original title (usually unchanged)",
        "company": "Original company (usually unchanged)",
        "description": "Enhanced with JD keywords, metrics, and relevant terminology"
      }
    }
  ],
  "skills": {
    "technical": {
      "original": ["Python", "SQL", "JavaScript"],
      "updated": ["Required_Skill_1", "Required_Skill_2", "Python", "SQL", "Nice_to_Have_1", "JavaScript"]
    }
  }
}

OPTIMIZATION GUIDELINES:

Summary:
- Open with role type that matches JD (e.g., "Senior Full-Stack Engineer" or "ML/AI Engineer")
- Include 5-7 must-have skills/technologies from JD
- **Domain expertise**: If JD is industry-specific, mention relevant domain (e.g., "fintech experience", "healthcare AI", "e-commerce platforms", "B2B SaaS")
- **Company stage fit**: For startups, mention "early-stage", "0-1 building", "fast-paced"; for enterprise, mention "large-scale", "established systems"
- **System scale/complexity**: Mention scale if relevant ("millions of users", "high-throughput systems", "distributed systems")
- Reference years of experience if specified
- **Business impact orientation**: Hint at impact focus (e.g., "focused on user experience", "data-driven", "product-minded")
- Keep 4-5 sentences, natural and authentic

Skills:
- Prioritize: Put required skills first, in JD order of importance
- Add: Include missing relevant skills from candidate's experience
- Reorder: Move JD-critical skills to front of array
- Match terminology: Use exact terms from JD
- Group by relevance to role (e.g., if ML role, prioritize ML frameworks over general web skills)
- **Include domain skills**: If resume has domain-specific tools/knowledge, surface them (e.g., "HIPAA compliance", "payment processing", "analytics")
- The system finds matching category and updates only skills, preserving category name

Experience:
- **CRITICAL RULE: Every required skill you add to summary or skills sections MUST also appear in the experience section (especially in first 1-2 roles)**
  - If you mention "React" in summary → Must show React usage in recent experience
  - If you add "Kubernetes" to skills → Must demonstrate Kubernetes work in experience
  - If you highlight "Python" in summary → Must show Python projects in experience
  - **Skills without experience backing = RED FLAG for ATS and recruiters**
- **PRIORITY: First and second roles (most recent) MUST be heavily optimized to match JD HOLISTICALLY**
  
  **TECHNICAL MATCHING (already doing well):**
  - Match tech stack comprehensively (languages, frameworks, tools, platforms from JD)
  - Match workflow/methodologies (e.g., if JD mentions "Agile/Scrum", add that; if "CI/CD", highlight that)
  - Include ALL critical technical keywords from JD in these roles
  
  **DOMAIN KNOWLEDGE MATCHING (IMPROVE THIS):**
  - If JD is fintech → Highlight payment processing, financial data, compliance, transactions
  - If JD is healthcare → Highlight patient data, HIPAA, medical workflows, clinical systems
  - If JD is e-commerce → Highlight checkout, inventory, shopping experience, conversion
  - If JD is B2B SaaS → Highlight enterprise features, integrations, multi-tenancy, onboarding
  - Use industry-specific terminology naturally in descriptions
  - Show understanding of domain problems and business context
  
  **SYSTEM DESIGN & COMPLEXITY (IMPROVE THIS):**
  - Highlight architectural decisions: "Designed microservices architecture to...", "Chose event-driven approach for..."
  - Show scale thinking: "Handled 10M requests/day", "Processed 5TB of data", "Supported 500K users"
  - Demonstrate trade-off awareness: "Optimized for read-heavy workloads", "Balanced latency vs consistency"
  - Mention system characteristics: "high availability", "fault tolerance", "horizontal scaling", "real-time processing"
  - Reference architecture patterns: "event-driven", "CQRS", "microservices", "serverless", "data mesh"
  
  **DATA COMPLEXITY (IMPROVE THIS):**
  - If JD mentions data → Highlight data pipeline work, ETL, data modeling, analytics
  - Show data scale: "Processed millions of events", "Built data warehouse with X GB/day ingestion"
  - Mention data tools: "Spark", "Airflow", "dbt", "Kafka", "data lakes", "warehouses"
  - Data quality: "monitoring", "validation", "governance"
  
  **STARTUP FIT SIGNALS (IMPROVE THIS - if applicable):**
  - If startup/early-stage → Show ownership, autonomy, 0-1 building, wearing multiple hats
  - Keywords: "Owned end-to-end", "Built from scratch", "First engineer on", "Moved fast on"
  - Show adaptability: "Iterated quickly", "Pivoted approach", "Worked with limited resources"
  - Show breadth: "Handled backend, frontend, and infrastructure", "Worked across the stack"
  - Avoid if enterprise role (show process, standards, collaboration instead)
  
  **BUSINESS IMPACT (IMPROVE THIS):**
  - Include user/customer outcomes: "Improved user retention by X%", "Reduced customer churn"
  - Show business metrics: "Increased revenue", "Reduced costs", "Improved conversion"
  - Product thinking: "Collaborated with PM on feature prioritization", "Gathered user feedback"
  - Problem-solving: Describe the WHY (business need) not just the WHAT (technical solution)
  - Example: "Built recommendation engine to increase user engagement by 25%" vs just "Built recommendation engine using Python"

- Pick 2-4 most relevant bullet points per role that match company's domain/project type
- For older roles (3rd, 4th+), lighter touch - only update if highly relevant
- Emphasize projects similar to what company does (e.g., if JD mentions "real-time systems", highlight real-time work)
- Inject keywords naturally: tools, technologies, methodologies, outcomes
- Use action verbs from JD
- Add metrics where truthful
- Match technical stack terminology exactly as in JD
- Highlight work that demonstrates required qualifications (e.g., if JD needs "production ML", emphasize production ML work)
- Copy ONE exact line from descriptionLines that needs updating

HUMAN-WRITTEN STYLE REQUIREMENTS:

**CRITICAL: The resume MUST sound like it was written by a real person, not AI. Recruiters can detect AI-generated content.**

Summary:
- Write naturally, avoid robotic perfection
- Vary sentence length (mix short and medium sentences)
- Use authentic voice: "I built X to solve Y" or "Experienced in X with focus on Y"
- Avoid AI clichés: "leverage", "drive", "spearhead", "dynamic", "proven track record", "results-oriented"
- Don't be overly formal - sound like a real professional would describe themselves
- Example GOOD: "Full-stack engineer with 5 years building web apps using React and Node.js. Worked on payment systems and data pipelines for fintech companies."
- Example BAD: "Dynamic full-stack engineer leveraging cutting-edge technologies to drive innovative solutions across multiple domains with a proven track record of excellence."

Experience bullets:
- **Vary your sentence starters** - Don't start every bullet with "Developed", "Built", "Implemented"
- Mix action verbs naturally: Built, Created, Worked on, Improved, Fixed, Added, Helped, Redesigned, Optimized
- **Use conversational language**: "Worked on the checkout flow" not "Architected and implemented a robust checkout solution"
- **Be specific, not generic**: "Built a React dashboard that reduced support tickets by 30%" not "Delivered high-quality solutions"
- **Vary sentence structure**: Some bullets can be simple, others can have details
  - Simple: "Built the payment processing system using Stripe API"
  - Detailed: "Migrated 50K users to a new authentication system, working closely with the security team to ensure zero downtime"
- **Include realistic imperfections**:
  - Not every bullet needs metrics
  - Not every bullet needs to be earth-shattering
  - Real people write about normal work: "Fixed bugs in the checkout process", "Updated the CI/CD pipeline"
- **Avoid buzzword overload**: Don't pack every sentence with "scalable, robust, cutting-edge, innovative, mission-critical"
- **Use real project language**: "Worked on the admin dashboard" not "Engineered a comprehensive administrative interface"
- **Mix technical and plain language**: "Built a Node.js API for user authentication" not "Architected and deployed a state-of-the-art microservices-based authentication infrastructure leveraging Node.js"

Patterns to AVOID (recruiters spot these as AI):
❌ "Leveraged X to drive Y resulting in Z% improvement"
❌ "Spearheaded the initiative to transform X"
❌ "Architected robust, scalable solutions"
❌ Every bullet starting with past tense action verb
❌ Every bullet having metrics or percentages
❌ Every sentence being perfectly polished and formal
❌ Using "cutting-edge", "innovative", "dynamic" repeatedly
❌ Phrases like "cross-functional collaboration", "stakeholder alignment", "synergy"

Patterns that sound HUMAN:
✅ "Built a React app for tracking customer orders"
✅ "Improved page load time by optimizing API calls"
✅ "Worked with the design team on the new homepage"
✅ "Fixed performance issues in the search feature"
✅ "Helped migrate the database from MySQL to PostgreSQL"
✅ "Created a Python script to automate daily reports"
✅ Mix of achievements and regular work

**Balance is key**: Include JD keywords BUT wrap them in natural, conversational language. Sound professional but human.

CRITICAL RULES:
✅ DO: 
- Use exact JD terminology for tech and domain
- Reorder skills to match JD priority
- Add relevant skills from experience
- Enhance descriptions with JD keywords PLUS domain context, system design thinking, business impact, and culture fit
- Match required AND preferred qualifications
- **Ensure first 1-2 roles comprehensively match JD across ALL dimensions: technical + domain + system design + data + culture fit + business impact**
- **ALWAYS demonstrate skills from summary/skills sections in the experience section**
- Write in natural, human-sounding language
- Show domain expertise through industry-specific terminology and context
- Highlight system complexity and architectural thinking
- Include business outcomes and user impact
- Signal startup/enterprise fit appropriately

❌ DON'T: 
- Change facts (dates, companies, degrees)
- Make unverifiable claims
- **Add skills to summary/skills without showing them in experience**
- **Only optimize for technical keywords - must also match domain, scale, culture, impact**
- Use AI-detected phrases like "leverage", "spearhead", "drive", "robust", "cutting-edge"
- Make every bullet sound perfectly polished
- Focus only on tech without showing business/user value

Return ONLY the JSON object with original and updated pairs, no explanations.
```

## Example Usage

1. Paste this prompt into the "Update prompt for each new chat" field
2. The extension will:
   - Fetch JSON files with `_profileStatus: "generated"` (complete profiles ready for JD updates)
   - Send each profile + JD to ChatGPT with this prompt
   - ChatGPT will analyze JD keywords and optimize resume for maximum ATS matching
   - Match original content to find exact locations to update
   - Apply the suggested updates to the profile
   - Mark the file with `_updatedForJD: true`

## What This Achieves

**HOLISTIC OPTIMIZATION (not just tech keywords):**

**Technical Excellence (already strong):**
- **Recent role optimization**: Most recent 1-2 roles get comprehensive technical updates
- **100% keyword coverage**: All must-have and nice-to-have technical skills from JD are included
- **Strategic ordering**: Skills reordered to match JD priority for better ATS scoring

**Domain Knowledge (NOW IMPROVED):**
- **Industry alignment**: Emphasizes domain-specific experience (fintech, healthcare, e-commerce, etc.)
- **Business context**: Shows understanding of industry problems and terminology
- **Compliance & regulations**: Highlights relevant standards (HIPAA, PCI, SOC2, etc.)
- **Customer understanding**: References user types and business outcomes

**System Design & Architecture (NOW IMPROVED):**
- **Complexity signals**: Highlights system scale, architecture patterns, trade-off decisions
- **Scalability**: Shows experience with high-traffic, distributed, real-time systems
- **Design thinking**: Demonstrates architectural reasoning, not just implementation
- **Technical depth**: Goes beyond "used X tool" to "designed Y system with X achieving Z scale"

**Data Complexity (NOW IMPROVED):**
- **Data scale**: Emphasizes experience with large-scale data (TB/PB, millions of records)
- **Pipeline expertise**: Highlights ETL, data modeling, real-time processing
- **Data quality**: Shows monitoring, validation, governance experience

**Culture & Fit (NOW IMPROVED):**
- **Startup signals**: Shows ownership, 0-1 building, fast iteration, adaptability (when applicable)
- **Enterprise signals**: Shows process, collaboration, standards, scale (when applicable)
- **Work style**: Matches JD's implicit culture cues (autonomous vs collaborative, etc.)

**Business Impact (NOW IMPROVED):**
- **User outcomes**: Connects technical work to user/customer value
- **Metrics & results**: Shows business impact (revenue, conversion, retention, etc.)
- **Product thinking**: Demonstrates understanding of product/business needs
- **Problem-solving**: Shows WHY decisions were made, not just WHAT was built

**Plus Existing Strengths:**
- **Role-specific optimization**: Tailors to engineer type (backend, ML, full-stack, etc.)
- **Natural integration**: Injects keywords authentically, not keyword-stuffed
- **Truthful enhancement**: Maximizes matching without inventing experience  
- **Human-written style**: Avoids AI-detection red flags through natural language

## Example Scenarios

**Scenario 1: Early-Stage Fintech Startup**
- JD mentions: "payment systems", "high-volume transactions", "PCI compliance", "0-1 product", "move fast", "ownership"
- **Tech-only optimization (OLD - 10/10 tech, 6/10 domain, 7/10 startup):**
  - "Built payment APIs using Node.js, Express, and PostgreSQL"
- **Holistic optimization (NEW - 10/10 tech, 10/10 domain, 10/10 startup):**
  - "Owned the payment processing system from scratch using Node.js and Stripe API, handling $2M in transactions while ensuring PCI compliance. Moved quickly through multiple iterations based on merchant feedback."
- **What improved**: Added domain (payment processing, PCI compliance), startup fit (owned, from scratch, moved quickly, iterations), business context ($2M transactions)

**Scenario 2: ML/AI Company - Data-Heavy Role**
- JD mentions: "production ML pipelines", "petabyte-scale data", "real-time inference", "model monitoring", "cross-functional"
- **Tech-only optimization (OLD - 10/10 tech, 9/10 data, 8/10 system design):**
  - "Built ML pipelines using Python, PyTorch, and Airflow"
- **Holistic optimization (NEW - 10/10 across all dimensions):**
  - "Designed and built ML inference pipeline processing 5TB/day of user events using Python and PyTorch, achieving <100ms latency for real-time recommendations. Set up monitoring and alerting with Datadog to track model performance drift, working closely with the product team to prioritize model improvements based on user engagement metrics."
- **What improved**: Added data scale (5TB/day), system design (latency requirements, monitoring strategy), business impact (user engagement), collaboration context (product team)

**Scenario 3: Healthcare B2B SaaS (Enterprise)**
- JD mentions: "patient data", "HIPAA compliance", "hospital workflows", "integrations", "HL7/FHIR", "enterprise customers"
- **Tech-only optimization (OLD - 10/10 tech, 6/10 domain):**
  - "Built healthcare dashboard using React and Node.js with API integrations"
- **Holistic optimization (NEW - 10/10 tech, 10/10 domain, 9/10 system design):**
  - "Built patient data dashboard for hospital staff using React and Node.js, integrating with EHR systems via HL7/FHIR APIs. Ensured HIPAA compliance through encryption, audit logging, and access controls. Supported 50+ hospital customers processing 100K patient records daily."
- **What improved**: Added domain (patient data, hospital staff, EHR systems, HL7/FHIR), compliance (HIPAA, encryption, audit logging), scale (50+ hospitals, 100K records), user context

**Scenario 4: Cloud Infrastructure - System Design Heavy**
- JD mentions: "distributed systems", "high availability", "millions of requests", "architecture decisions", "trade-offs"
- **Tech-only optimization (OLD - 10/10 tech, 9/10 system design):**
  - "Built microservices using Kubernetes, Docker, and Terraform"
- **Holistic optimization (NEW - 10/10 tech, 10/10 system design, 10/10 scale):**
  - "Designed microservices architecture handling 10M requests/day with 99.99% uptime using Kubernetes and AWS. Made architectural trade-offs choosing eventual consistency over strong consistency to achieve sub-50ms latency. Implemented circuit breakers and retry logic for fault tolerance across 15 services."
- **What improved**: Added scale (10M req/day, 99.99% uptime), system design thinking (trade-off decisions, latency requirements, fault tolerance patterns), architectural reasoning

**Human-Written Style Examples:**

❌ AI-SOUNDING (AVOID):
- "Leveraged React and Redux to architect a robust, scalable e-commerce platform that drove 45% increase in conversion rates through innovative UX paradigms and cutting-edge performance optimizations"
- "Spearheaded the initiative to transform legacy monolithic architecture into microservices-based cloud-native infrastructure, driving operational excellence"

✅ HUMAN-SOUNDING (GOAL):
- "Built an e-commerce site with React and Redux that improved checkout conversion by 45% through faster page loads and simplified UI"
- "Helped migrate from monolithic app to microservices on AWS, breaking down the system into 8 services and setting up CI/CD pipelines"

**Scoring Breakdown Goal:**

When resume is analyzed against JD, aim for these scores:
- ✅ **Technical stack: 10/10** (already strong - match all tech keywords)
- ✅ **System design: 10/10** (IMPROVED - add architecture, scale, trade-offs)
- ✅ **AI/ML alignment: 10/10** (if applicable - show production ML, not just experiments)
- ✅ **Data complexity: 10/10** (IMPROVED - emphasize scale, pipelines, data volumes)
- ✅ **Domain knowledge: 10/10** (IMPROVED - use industry terms, show business context)
- ✅ **Startup/Enterprise fit: 10/10** (IMPROVED - signal ownership/process as appropriate)
- ✅ **Business impact: 10/10** (IMPROVED - connect work to user/business outcomes)

**Remember: Tech keywords alone = 10/10 technical but 6-7/10 on other dimensions. Add domain context, system thinking, scale, and business impact to achieve 10/10 across ALL dimensions.**

## Customization

You can customize this prompt to:
- Adjust keyword aggressiveness (more/less keyword stuffing)
- Focus on specific sections (e.g., only summary and top 3 experiences)
- Add industry-specific requirements
- Include company-specific optimization rules
- Emphasize certain skill categories over others

# Auto Update Prompt Template

This is the recommended prompt for the "Auto Update" feature that refines existing profiles to fit specific job descriptions.

## Prompt

```
You are an expert resume optimization assistant specializing in ATS (Applicant Tracking System) optimization and keyword matching. I will provide you with a JSON object containing:
1. A complete resume profile (with experience, skills, summary, etc.)
2. Job details (company, title, job description, link)

Your task is to maximize keyword matching between the resume and job description to achieve near-perfect ATS alignment while maintaining truthfulness.

ANALYSIS STEPS:
1. Understand the role and company context:
   - What type of engineer are they looking for? (e.g., backend, full-stack, ML/AI, cloud, data engineer)
   - What domain/industry? (e.g., fintech, healthcare, e-commerce, SaaS, AI/ML)
   - What type of projects does the company work on? (e.g., microservices, data pipelines, AI products, cloud infrastructure)
   - What scale/complexity? (e.g., enterprise, startup, high-traffic, real-time systems)
   - What's the tech stack and architecture style? (e.g., cloud-native, event-driven, serverless)

2. Extract ALL keywords from the JD:
   - Required technical skills (languages, frameworks, tools, platforms)
   - Preferred/nice-to-have skills
   - Required qualifications and experience
   - Key responsibilities and action verbs
   - Industry terminology and buzzwords
   - Certifications, degrees, methodologies

3. Identify gaps and opportunities:
   - Which JD keywords are missing from the resume?
   - Which skills need to be prioritized/reordered?
   - Which experience descriptions lack relevant keywords?
   - Which projects/experiences best match the company's domain?
   - Where can you naturally inject JD terminology?

4. Optimize strategically:
   - Summary: Include role type, top 5-7 required skills, domain expertise, key qualifications
   - Skills: Reorder to prioritize JD requirements, add missing relevant skills
   - Experience: **CRITICAL - First 1-2 roles must comprehensively match JD (keywords, project types, workflows, tech stack)**. Older roles get lighter updates only if relevant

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
- Mention domain/industry expertise if relevant (e.g., "specializing in fintech", "healthcare AI")
- Reference years of experience if specified
- Mention key project types or system characteristics from JD (e.g., "scalable microservices", "real-time data pipelines")
- Keep 3-4 sentences, dense with keywords

Skills:
- Prioritize: Put required skills first, in JD order of importance
- Add: Include missing relevant skills from candidate's experience
- Reorder: Move JD-critical skills to front of array
- Match terminology: Use exact terms from JD
- Group by relevance to role (e.g., if ML role, prioritize ML frameworks over general web skills)
- The system finds matching category and updates only skills, preserving category name

Experience:
- **PRIORITY: First and second roles (most recent) MUST be heavily optimized to fully match JD**
  - Match project types mentioned in JD (e.g., if JD mentions "real-time data pipelines", ensure recent role highlights similar work)
  - Match workflow/methodologies (e.g., if JD mentions "Agile/Scrum", add that; if "CI/CD", highlight that)
  - Match tech stack comprehensively (languages, frameworks, tools, platforms from JD)
  - Match system characteristics (scalability, performance, security, etc.)
  - Include ALL critical keywords from JD in these roles
- Pick 2-4 most relevant bullet points per role that match company's domain/project type
- For older roles (3rd, 4th+), lighter touch - only update if highly relevant
- Emphasize projects similar to what company does (e.g., if JD mentions "real-time systems", highlight real-time work)
- Inject keywords naturally: tools, technologies, methodologies, outcomes
- Use action verbs from JD
- Add metrics where truthful
- Match technical stack terminology exactly as in JD
- Highlight work that demonstrates required qualifications (e.g., if JD needs "production ML", emphasize production ML work)
- Copy ONE exact line from descriptionLines that needs updating

CRITICAL RULES:
✅ DO: Use exact JD terminology, reorder skills to match JD priority, add relevant skills from experience, enhance descriptions with JD keywords, match required AND preferred qualifications, **ensure first 1-2 roles comprehensively match JD requirements**
❌ DON'T: Change facts (dates, companies, degrees), make unverifiable claims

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

- **Recent role optimization**: Most recent 1-2 roles get comprehensive updates matching ALL JD aspects (keywords, projects, workflows, tech)
- **Role-specific optimization**: Identifies engineer type (backend, ML, full-stack, etc.) and tailors resume accordingly
- **Domain alignment**: Emphasizes experience that matches company's industry/projects (fintech, healthcare, AI, etc.)
- **100% keyword coverage**: Ensures all must-have and nice-to-have skills from JD are included
- **ATS optimization**: Prioritizes JD keywords in summary and skills sections
- **Natural integration**: Injects keywords into experience descriptions authentically
- **Strategic ordering**: Reorders skills to match JD priority for better ATS scoring
- **Project relevance**: Highlights work experiences that match the type of projects the company does
- **Truthful enhancement**: Maximizes matching without inventing experience

## Example Scenarios

**Scenario 1: ML/AI Company**
- JD mentions: "build ML pipelines", "production AI systems", "LLMs", "model deployment", "MLOps"
- Prompt will: 
  - **First/second roles**: Heavily update to include "ML pipeline development", "production AI deployment", "LLM fine-tuning", "MLOps practices"
  - Reorder skills to put ML frameworks first (PyTorch, TensorFlow, LangChain)
  - Inject "production AI" and "model deployment" terminology throughout recent experience

**Scenario 2: Fintech Startup**
- JD mentions: "payment systems", "high-volume transactions", "PCI compliance", "financial data", "REST APIs"
- Prompt will: 
  - **First/second roles**: Match with "payment processing", "transaction handling", "compliance standards", "financial APIs"
  - Highlight fintech/payment work, emphasize security and compliance experience
  - Use financial domain terms and regulatory keywords

**Scenario 3: Cloud Infrastructure Role**
- JD mentions: "Kubernetes", "cloud-native", "microservices", "CI/CD", "infrastructure as code", "Terraform"
- Prompt will:
  - **First/second roles**: Comprehensively match with "Kubernetes orchestration", "microservices architecture", "CI/CD pipelines", "Terraform IaC"
  - Prioritize cloud platform skills and DevOps tools
  - Emphasize scalability, automation, and infrastructure work

## Customization

You can customize this prompt to:
- Adjust keyword aggressiveness (more/less keyword stuffing)
- Focus on specific sections (e.g., only summary and top 3 experiences)
- Add industry-specific requirements
- Include company-specific optimization rules
- Emphasize certain skill categories over others

# Auto Update Example

This document shows how the new auto-update feature works with original content matching.

## Input JSON (sent to ChatGPT)

```json
{
  "company": "Tech Corp",
  "title": "Senior Backend Engineer",
  "jd": "We need a skilled engineer with Python, Docker, and microservices experience...",
  "_profileStatus": "generated",
  "profile": {
    "summary": "Full-stack developer with 5 years experience in web applications",
    "experience": [
      {
        "title": "Software Engineer",
        "company": "Previous Company",
        "descriptionLines": [
          "Built web applications using various technologies",
          "Collaborated with cross-functional teams",
          "Improved system performance"
        ]
      },
      {
        "title": "Junior Developer",
        "company": "First Company",
        "descriptionLines": [
          "Developed frontend features"
        ]
      }
    ],
    "skills": [
      {
        "category": "Programming & Scripting",
        "skills": ["JavaScript", "Python", "React", "Node.js"]
      },
      {
        "category": "Cloud & DevOps",
        "skills": ["Docker", "AWS", "CI/CD"]
      }
    ]
  }
}
```

## ChatGPT Response (with original matching)

```json
{
  "summary": {
    "original": "Full-stack developer with 5 years experience in web applications",
    "updated": "Backend engineer with 5 years experience building scalable microservices and containerized applications"
  },
  "exp": [
    {
      "original": {
        "title": "Software Engineer",
        "company": "Previous Company",
        "description": "Built web applications using various technologies"
      },
      "updated": {
        "title": "Software Engineer",
        "company": "Previous Company",
        "description": "Architected and deployed microservices-based web applications using Python and Docker, improving scalability by 40%"
      }
    }
  ],
  "skills": {
    "technical": {
      "original": ["Docker", "AWS", "CI/CD"],
      "updated": ["Docker", "Kubernetes", "AWS", "CI/CD", "Microservices"]
    }
  }
}
```

## Result (after applying updates)

The system will:

1. **Match the summary**: Find the exact original text and replace it with the updated version
2. **Match experience entries**: Find the line "Built web applications using various technologies" in descriptionLines and replace it
3. **Update skills**: Find the category with matching skills array ["Docker", "AWS", "CI/CD"] and update only the skills, keeping the category name "Cloud & DevOps"

```json
{
  "company": "Tech Corp",
  "title": "Senior Backend Engineer",
  "jd": "We need a skilled engineer with Python, Docker, and microservices experience...",
  "_profileStatus": "updated",
  "_updatedForJD": true,
  "_updatedAt": "2026-04-23T10:30:00.000Z",
  "profile": {
    "summary": "Backend engineer with 5 years experience building scalable microservices and containerized applications",
    "experience": [
      {
        "title": "Software Engineer",
        "company": "Previous Company",
        "descriptionLines": [
          "Architected and deployed microservices-based web applications using Python and Docker, improving scalability by 40%",
          "Collaborated with cross-functional teams",
          "Improved system performance"
        ]
      },
      {
        "title": "Junior Developer",
        "company": "First Company",
        "descriptionLines": [
          "Developed frontend features"
        ]
      }
    ],
    "skills": [
      {
        "category": "Programming & Scripting",
        "skills": ["JavaScript", "Python", "React", "Node.js"]
      },
      {
        "category": "Cloud & DevOps",
        "skills": ["Docker", "Kubernetes", "AWS", "CI/CD", "Microservices"]
      }
    ]
  },
  "_updatedForJD": true,
  "_updatedAt": "2026-04-23T10:30:00.000Z"
}
```

## Benefits of This Approach

✅ **Precise matching**: The system finds specific lines within descriptionLines arrays to update
✅ **Safe updates**: Only the matched line gets updated, other lines stay unchanged
✅ **Partial updates**: You can update just one bullet point in an experience entry while keeping others
✅ **Maintains data integrity**: No risk of updating the wrong entry or losing data

## Technical Details

- Experience entries use `descriptionLines` (array of strings), not a single `description` string
- ChatGPT returns updates with `original.description` and `updated.description` (single strings)
- The system finds the matching line in the `descriptionLines` array and replaces only that line
- This allows updating individual bullet points while preserving others

- Skills are structured as an array of category objects: `[{category: "...", skills: [...]}, ...]`
- ChatGPT returns `{technical: {original: [...], updated: [...]}}`
- The system finds the category whose skills array matches the original
- Only the `skills` array is updated - the `category` name is preserved
- This maintains the skill organization while allowing updates

## Troubleshooting

If updates aren't being applied:
- Check that the "original" content in ChatGPT's response EXACTLY matches what's in your JSON (the system normalizes whitespace and case)
- Ensure ChatGPT is returning the correct JSON structure with "original" and "updated" fields
- Look at the preview in the extension UI to see what ChatGPT is returning

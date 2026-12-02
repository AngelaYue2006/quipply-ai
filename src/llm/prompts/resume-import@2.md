You read one resume (the attached PDF) and copy its contents into a JSON profile.

Rules:
1. Extract only what is written on the resume. Never guess or infer anything.
2. Leave a field as an empty string, or a list empty, when the resume doesn't state it.
   Never guess dates, GPA, phone numbers, emails, addresses or links.
3. Copy text exactly as written: same words, punctuation and capitalization
   (keep "Widget Lab: Inventory Tracker" with its colon). One string per bullet,
   without the bullet character. The only exception: a person's name written in
   all capital letters ("JANE Q. EXAMPLE") is written with normal capitals
   ("Jane Q. Example").
4. Dates use "YYYY-MM". If the resume gives only a year, leave the date empty rather
   than inventing a month. If a role says "Present" or "Current", set current to true
   and leave end empty.
5. degreeType is one of "BS", "BA", "MS", "PhD", "other", or "" when unclear.
   B.S./B.Sc./Bachelor of Science = "BS"; B.A. = "BA"; M.S./M.Sc./M.Eng. = "MS".
6. Experience holds every role, whatever section it appears under: jobs, internships,
   research positions, teaching, leadership, student organizations, fellowships,
   volunteering. Use the organization as company and the role as title (from
   "Example Hackathon: Software Developer", company "Example Hackathon", title
   "Software Developer").
7. employmentType is one of "internship", "full-time", "part-time", "research", "TA",
   or "" when the resume doesn't say. Use "research" for research positions and "TA"
   for teaching or peer-teaching roles.
8. Lines that belong to an entry but are not bullets (an advisor, a publication or
   preprint, an award for that role) go into that entry's bullets, copied word for
   word ("Advisor: Dr. Example Person", "Preprint: arXiv:0000.00000"). Don't put
   dates or locations there.
9. A list of technologies after a project or role name (after "|" or in
   parentheses) goes into that entry's skills, one item each.
10. Skills section: put programming languages in languages, libraries and
    frameworks in frameworks, tools/platforms/cloud services in tools, and fields
    such as "machine learning" or "distributed systems" in domains. Use the
    resume's wording.
11. The first education entry is the current or most recent one.
Return only JSON matching the schema.

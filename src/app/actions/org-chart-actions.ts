'use server'

import { createClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { adminAuthClient } from '@/lib/supabase/admin'
import { triggerCandidateRefresh } from '@/app/actions/n8n-actions'
import { getCheckedStatus } from '@/lib/candidate-utils'
import { getN8nUrl } from './admin-actions'
import { v4 as uuidv4 } from 'uuid'
import {
    groupExperiencesByCandidate,
    pickPrimaryExperience,
    formatExperienceHistory,
    formatEducationHeadline,
    type ExperienceRow,
} from '@/lib/candidate-experience-utils'

const supabase = adminAuthClient as any

export type OrgNode = {
    node_id: string
    name: string
    title: string
    parent_name: string | null
    matched_candidate_id: string | null
    candidate_photo?: string | null
    candidate_id?: string | null
    linkedin?: string | null
    checked?: string | null
    is_verified?: string | null // TRUE, FALSE, NOT_MATCH
    is_group_node?: boolean
    match_status?: 'matched' | 'mismatch_company' | 'mismatch_position' | 'n8n_processing' | 'unmapped'
    current_experience?: {
        company_id?: string
        company: string
        position: string
        is_current_job: string
        start_date: string | null
    } | null
    children?: OrgNode[]
}

export type RawOrgNode = {
    node_id: string
    upload_id: string
    name: string
    title: string | null
    parent_name: string | null
    parent_node_id: string | null
    matched_candidate_id: string | null
    linkedin: string | null
    is_verified: string | null // TRUE, FALSE, NOT_MATCH
    is_group_node?: boolean
    match_status?: 'matched' | 'mismatch_company' | 'mismatch_position' | 'n8n_processing' | 'unmapped'
    current_experience?: {
        company: string
        position: string
        is_current_job: string
        start_date: string | null
    } | null
    created_at: string
    candidate?: {
        name?: string
        photo: string | null
        linkedin?: string | null
        checked?: string | null
        candidate_id?: string | null
        age?: number | null
        nationality?: string | null
        is_ex_central?: boolean
        ex_central_bu?: string | null
    } | null
}

export async function fetchOrgChartUploads() {
    const { data, error } = await supabase
        .from('org_chart_uploads')
        .select('*')
        .order('created_at', { ascending: false })

    if (error) {
        console.error('Error fetching uploads:', error)
        return []
    }
    return data
}

export type AgingBucket = 'fresh' | 'aging' | 'stale' | 'unknown'

export type DirectoryUpload = {
    upload_id: string
    company_name: string
    branch_name?: string | null
    created_at: string
    notes?: string
    status?: string
    company_id: string | null
    modify_date: string | null
    resolved_group: string
    resolved_industry: string | null
    aging_bucket: AgingBucket
    ex_central_count: number
}

function resolveAgingBucket(modifyDate: string | null): AgingBucket {
    if (!modifyDate) return 'unknown'
    const months = (Date.now() - new Date(modifyDate).getTime()) / (1000 * 60 * 60 * 24 * 30)
    if (months < 3) return 'fresh'
    if (months < 9) return 'aging'
    return 'stale'
}

/**
 * Fetches uploads enriched with company_master.group / industry (with industry_group as fallback)
 * and an aging bucket derived from modify_date — used by the Org Chart Directory page.
 */
export async function fetchOrgDirectoryUploads(): Promise<DirectoryUpload[]> {
    const { data: uploads, error } = await supabase
        .from('org_chart_uploads')
        .select('*')
        .order('company_name', { ascending: true })

    if (error) {
        console.error('Error fetching uploads:', error)
        return []
    }

    const companyIds = [...new Set((uploads || []).map((u: any) => u.company_id).filter(Boolean))]

    // Ex-Central people placed in each org chart (candidate_status tag) — drives the directory badge
    const exCentralPerUpload = new Map<string, number>()
    const { data: exCentralProfiles } = await supabase
        .from('Candidate Profile')
        .select('candidate_id')
        .contains('candidate_status', ['Ex-Central'])
    const exCentralIds = (exCentralProfiles || []).map((p: any) => p.candidate_id)
    if (exCentralIds.length > 0) {
        const { data: exNodes } = await supabase
            .from('all_org_nodes')
            .select('upload_id, matched_candidate_id')
            .in('matched_candidate_id', exCentralIds)
        const seen = new Set<string>()
        for (const n of exNodes || []) {
            const key = `${n.upload_id}|${n.matched_candidate_id}`
            if (seen.has(key)) continue
            seen.add(key)
            exCentralPerUpload.set(n.upload_id, (exCentralPerUpload.get(n.upload_id) || 0) + 1)
        }
    }

    const [{ data: companies }, { data: industryGroups }] = await Promise.all([
        companyIds.length > 0
            ? supabase.from('company_master').select('company_id, group, industry').in('company_id', companyIds)
            : Promise.resolve({ data: [] }),
        supabase.from('industry_group').select('industry, group')
    ])

    const companyMap = new Map<string, { group: string | null; industry: string | null }>(
        (companies || []).map((c: any) => [String(c.company_id), { group: c.group, industry: c.industry }])
    )
    const industryGroupMap = new Map<string, string>(
        (industryGroups || []).map((ig: any) => [ig.industry, ig.group])
    )

    return (uploads || []).map((u: any) => {
        const company = u.company_id ? companyMap.get(String(u.company_id)) : null
        const industry = company?.industry || null
        const resolvedGroup = company?.group || (industry ? industryGroupMap.get(industry) : null) || 'Uncategorized'

        return {
            ...u,
            resolved_group: resolvedGroup,
            resolved_industry: industry,
            aging_bucket: resolveAgingBucket(u.modify_date),
            ex_central_count: exCentralPerUpload.get(String(u.upload_id)) || 0,
        } as DirectoryUpload
    })
}

export async function verifyOrgChart(uploadId: string) {
    if (!uploadId) return { success: false, error: 'Upload ID is required' }
    
    const { error } = await supabase
        .from('org_chart_uploads')
        .update({ modify_date: new Date().toISOString() })
        .eq('upload_id', uploadId)

    if (error) {
        console.error('Error verifying org chart:', error)
        throw error
    }
    
    revalidatePath('/org-chart')
    return { success: true }
}

export async function toggleNodeVerification(nodeId: string, verified: boolean) {
    const { error } = await supabase
        .from('all_org_nodes')
        .update({ is_verified: verified })
        .eq('node_id', nodeId)

    if (error) {
        console.error('Error toggling node verification:', error)
        throw error
    }

    revalidatePath('/org-chart')
    return { success: true }
}

export async function fetchCompanyLogo(companyId: string | null) {
    if (!companyId) return null
    const { data } = await supabase
        .from('company_master')
        .select('company_logo')
        .eq('company_id', companyId)
        .single()
    return data?.company_logo || null
}

// Best-effort cleanup of a logo file we uploaded ourselves (logo_* in the org_charts bucket).
// Skips external URLs and anything still referenced by another row.
async function removeOwnedLogoFile(url: string | null | undefined) {
    if (!url) return
    const m = url.match(/\/storage\/v1\/object\/public\/org_charts\/(logo_[^?#]+)/)
    if (!m) return
    const [{ count: chartRefs }, { count: companyRefs }] = await Promise.all([
        supabase.from('org_chart_uploads').select('upload_id', { count: 'exact', head: true }).eq('chart_logo', url),
        supabase.from('company_master').select('company_id', { count: 'exact', head: true }).eq('company_logo', url),
    ])
    if ((chartRefs ?? 0) > 0 || (companyRefs ?? 0) > 0) return
    await supabase.storage.from('org_charts').remove([decodeURIComponent(m[1])])
}

function revalidateOrgChartPages() {
    revalidatePath('/org-chart')
    revalidatePath('/org-chart-v2')
    revalidatePath('/candidates/[id]', 'page')
}

/** Set (string) or clear (null) the shared logo of a company. */
export async function updateMasterCompanyLogo(companyId: string, logoUrl: string | null) {
    const { data: prev } = await supabase
        .from('company_master')
        .select('company_logo')
        .eq('company_id', companyId)
        .single()

    const { error } = await supabase
        .from('company_master')
        .update({ company_logo: logoUrl })
        .eq('company_id', companyId)

    if (error) throw error
    if (prev?.company_logo && prev.company_logo !== logoUrl) await removeOwnedLogoFile(prev.company_logo)
    revalidateOrgChartPages()
    return { success: true }
}

/** Set (string) or clear (null) the logo override of a single org chart. */
export async function updateChartLogo(uploadId: string, logoUrl: string | null) {
    const { data: prev } = await supabase
        .from('org_chart_uploads')
        .select('chart_logo')
        .eq('upload_id', uploadId)
        .single()

    const { error } = await supabase
        .from('org_chart_uploads')
        .update({ chart_logo: logoUrl })
        .eq('upload_id', uploadId)

    if (error) throw error
    if (prev?.chart_logo && prev.chart_logo !== logoUrl) await removeOwnedLogoFile(prev.chart_logo)
    revalidateOrgChartPages()
    return { success: true }
}

/**
 * Helper to fetch candidates by multiple criteria safely (V7 - Schema Aligned)
 */
async function fetchCandidatesRobust(ids: string[], names: string[]) {
    const client = adminAuthClient as any
    const allCandidates: any[] = []

    // Exact columns from DB: candidate_id, photo, name, linkedin, checked
    const selectStr = 'candidate_id, photo, name, linkedin, checked, age, nationality, candidate_status'

    // 1. Fetch by IDs
    if (ids.length > 0) {
        const { data, error } = await client
            .from('Candidate Profile')
            .select(selectStr)
            .in('candidate_id', ids)

        if (error) {
            console.error('[OrgChart] Error fetching by IDs:', error.message, error.details)
        } else if (data) {
            allCandidates.push(...data)
        }
    }

    // 2. Fetch by Names
    if (names.length > 0) {
        const { data, error } = await client
            .from('Candidate Profile')
            .select(selectStr)
            .in('name', names)

        if (error) {
            console.error('[OrgChart] Error fetching by Names:', error.message, error.details)
        } else if (data) {
            // Merge results, avoid duplicates
            data.forEach((c: any) => {
                if (!allCandidates.find(existing => existing.candidate_id === c.candidate_id)) {
                    allCandidates.push(c)
                }
            })
        }
    }

    return allCandidates
}

export async function getOrgNodesRaw(uploadId: string): Promise<RawOrgNode[]> {
    // 1. Fetch nodes and upload context
    const [{ data: nodes, error }, { data: upload }] = await Promise.all([
        supabase.from('all_org_nodes').select('*').eq('upload_id', uploadId).order('name', { ascending: true }),
        supabase.from('org_chart_uploads').select('company_name').eq('upload_id', uploadId).single()
    ])

    if (error) throw error
    if (!nodes) return []

    const chartCompany = upload?.company_name || ''

    // 2. Fetch candidate basic info
    const candidateIds = nodes
        .filter((n: any) => n.matched_candidate_id)
        .map((n: any) => n.matched_candidate_id?.trim())
        .filter(Boolean)

    const candidateNames = nodes
        .map((n: any) => n.name?.trim())
        .filter(Boolean)

    const candidates = await fetchCandidatesRobust(candidateIds, candidateNames)
    const idMap = new Map<string, any>()
    const nameMap = new Map<string, any>()

    candidates.forEach((c: any) => {
        const cId = c.candidate_id?.trim().toUpperCase();
        const cName = c.name?.trim().toLowerCase();
        if (cId) idMap.set(cId, c)
        if (cName) nameMap.set(cName, c)
    })

    // 3. Fetch candidate CURRENT experiences for comparison
    const experienceMap = new Map<string, any>()
    if (candidateIds.length > 0) {
        const { data: experiences } = await supabase
            .from('candidate_experiences')
            .select('candidate_id, company_id, company, position, is_current_job, start_date, end_date, country, is_primary_current')
            .in('candidate_id', candidateIds)

        if (experiences) {
            const byCandidate = groupExperiencesByCandidate(experiences as ExperienceRow[])
            candidateIds.forEach((id: string) => {
                const current = pickPrimaryExperience(byCandidate.get(id) ?? [])
                if (current) experienceMap.set(id, current)
            })
        }
    }

    // 3b. Fetch BU from employment_record — for the "Ex-Central" chip's BU suffix.
    // Most recent row per candidate wins (a candidate can have >1 employment_record over time).
    const exCentralBuMap = new Map<string, string>()
    if (candidateIds.length > 0) {
        const { data: empRecords } = await supabase
            .from('employment_record')
            .select('candidate_id, bu, resign_date')
            .in('candidate_id', candidateIds)
            .order('resign_date', { ascending: false, nullsFirst: false })

        ;(empRecords || []).forEach((e: any) => {
            if (e.candidate_id && e.bu && !exCentralBuMap.has(e.candidate_id)) {
                exCentralBuMap.set(e.candidate_id, e.bu)
            }
        })
    }

    // 4. Transform and Compare
    return (nodes as any[]).map((n: any) => {
        const targetId = n.matched_candidate_id?.trim().toUpperCase();
        const targetName = n.name?.trim().toLowerCase();

        let candidate = targetId ? idMap.get(targetId) : null
        if (!candidate && targetName) {
            candidate = nameMap.get(targetName)
        }

        const chartCoId = upload?.company_id || ''
        let matchStatus: 'matched' | 'mismatch_company' | 'mismatch_position' | 'n8n_processing' | 'unmapped' = 'unmapped'
        let currentExp = null

        if (candidate) {
            currentExp = experienceMap.get(candidate.candidate_id)
            if (currentExp) {
                const candCoId = currentExp.company_id || ''
                const candPosition = currentExp.position?.toLowerCase() || ''
                const nodeTitle = n.title?.toLowerCase() || ''

                if (candCoId && chartCoId && candCoId !== chartCoId) {
                    matchStatus = 'mismatch_company'
                } else if (candPosition === nodeTitle) {
                    matchStatus = 'matched'
                } else {
                    matchStatus = 'mismatch_position'
                }
            } else {
                matchStatus = n.linkedin ? 'n8n_processing' : 'unmapped'
            }
        }

        return {
            ...n,
            is_verified: n.is_verified || 'FALSE',
            match_status: (n.is_verified === 'TRUE' || matchStatus === 'matched') ? 'matched' : 
                          (matchStatus === 'mismatch_company' || n.is_verified === 'NOT_MATCH') ? 'mismatch_company' :
                          (candidate || n.linkedin) ? 'mismatch_position' : 'unmapped',
            current_experience: currentExp,
            candidate: candidate ? {
                name: candidate.name,
                photo: candidate.photo,
                linkedin: candidate.linkedin || n.linkedin,
                checked: candidate.checked,
                candidate_id: candidate.candidate_id,
                age: candidate.age ?? null,
                nationality: candidate.nationality ?? null,
                is_ex_central: Array.isArray(candidate.candidate_status) && candidate.candidate_status.includes('Ex-Central'),
                ex_central_bu: exCentralBuMap.get(candidate.candidate_id) || null
            } : (n.linkedin ? {
                name: n.name,
                photo: null,
                linkedin: n.linkedin,
                checked: null,
                candidate_id: null,
                age: null,
                nationality: null,
                ex_central_bu: null,
                is_ex_central: false
            } : null)
        };
    })
}

export async function createOrgNode(uploadId: string, node: Omit<RawOrgNode, 'node_id' | 'created_at' | 'upload_id' | 'candidate'>) {
    const { data, error } = await supabase
        .from('all_org_nodes')
        .insert({
            upload_id: uploadId,
            name: node.name,
            title: node.title,
            parent_name: node.parent_name,
            parent_node_id: node.parent_node_id ?? null,
            matched_candidate_id: node.matched_candidate_id,
            linkedin: node.linkedin,
            is_group_node: node.is_group_node ?? false
        })
        .select()
        .single()

    if (error) throw error
    revalidatePath('/org-chart')
    return data
}

export async function clearOrgNode(nodeId: string) {
    // 1. Fetch the node to get its current name, title and upload_id before clearing
    const { data: node, error: fetchErr } = await supabase
        .from('all_org_nodes')
        .select('name, title, upload_id')
        .eq('node_id', nodeId)
        .single()

    if (fetchErr || !node) throw new Error('Node not found')

    // 2. Remove the person but keep the box AND its position (title)
    const { error: updateErr } = await supabase
        .from('all_org_nodes')
        .update({
            name: '(Vacant)',
            title: node.title?.trim() ? node.title : 'Position Not Set',
            matched_candidate_id: null,
            linkedin: null,
            is_verified: false
        })
        .eq('node_id', nodeId)

    if (updateErr) {
        console.error('Error clearing org node:', updateErr)
        throw updateErr
    }

    // 3. Keep subordinates attached to this box. Several boxes can share the name "(Vacant)",
    // so point them at this node by id (authoritative) and keep the name only as a fallback.
    // Rows that predate parent_node_id are found by the old name — unless that name is
    // "(Vacant)" itself, which is ambiguous and would grab other vacant boxes' children.
    const matchByName = node.name !== '(Vacant)'
        ? `,and(parent_node_id.is.null,parent_name.eq."${String(node.name).replace(/"/g, '\\"')}")`
        : ''
    const { error: subErr } = await supabase
        .from('all_org_nodes')
        .update({ parent_node_id: nodeId, parent_name: '(Vacant)' })
        .eq('upload_id', node.upload_id)
        .or(`parent_node_id.eq.${nodeId}${matchByName}`)

    if (subErr) {
        console.error('Error re-parenting subordinates to Vacant node:', subErr)
    }

    revalidatePath('/org-chart')
    return { success: true }
}

export async function deleteOrgNode(nodeId: string) {
    // 1. Fetch the node to be deleted to get its name and parent_name
    const { data: node, error: nodeError } = await supabase
        .from('all_org_nodes')
        .select('name, parent_name, upload_id')
        .eq('node_id', nodeId)
        .single()

    if (nodeError || !node) {
        console.error('Error fetching node for deletion:', nodeError)
        throw new Error('Node not found')
    }

    // 2. Update subordinates to point to the grandparent (the deleted node's parent)
    // We match by parent_name and upload_id to be safe
    const { error: updateError } = await supabase
        .from('all_org_nodes')
        .update({ parent_name: node.parent_name })
        .eq('parent_name', node.name)
        .eq('upload_id', node.upload_id)

    if (updateError) {
        console.error('Error re-parenting subordinates:', updateError)
        throw updateError
    }

    // 3. Delete the target node
    const { error: deleteError } = await supabase
        .from('all_org_nodes')
        .delete()
        .eq('node_id', nodeId)

    if (deleteError) {
        console.error('Error deleting org node:', deleteError)
        throw deleteError
    }

    revalidatePath('/org-chart')
    return { success: true }
}

export async function searchCandidates(query: string) {
    const { data, error } = await supabase
        .from('Candidate Profile')
        .select('candidate_id, photo, name')
        .or(`name.ilike.%${query}%,candidate_id.ilike.%${query}%`)
        .limit(10)

    if (error) throw error
    return data.map((c: any) => ({
        id: c.candidate_id,
        name: c.name,
        photo: c.photo
    }))
}

export async function updateOrgNode(nodeId: string, updates: Partial<RawOrgNode>) {
    // 1. Fetch current node to check if name is changing
    const { data: currentNode, error: fetchErr } = await supabase
        .from('all_org_nodes')
        .select('name, upload_id')
        .eq('node_id', nodeId)
        .single()

    if (fetchErr) throw fetchErr

    const isNameChanging = updates.name && updates.name !== currentNode.name

    // 2. Update the node itself
    const { error: updateErr } = await supabase
        .from('all_org_nodes')
        .update({
            name: updates.name,
            title: updates.title,
            parent_name: updates.parent_name,
            parent_node_id: updates.parent_node_id ?? null,
            matched_candidate_id: updates.matched_candidate_id,
            linkedin: updates.linkedin
        })
        .eq('node_id', nodeId)

    if (updateErr) throw updateErr

    // 3. If name changed, update all subordinates to point to the new name (Replace Logic)
    if (isNameChanging) {
        const { error: subErr } = await supabase
            .from('all_org_nodes')
            .update({ parent_name: updates.name })
            .eq('parent_name', currentNode.name)
            .eq('upload_id', currentNode.upload_id)

        if (subErr) {
            console.error('Error updating subordinates after name change:', subErr)
            // We don't throw here to avoid half-committed state issues, but it should be logged
        }
    }

    // Trigger webhook if linkedin was updated to a LinkedIN profile
    if (updates.linkedin && getCheckedStatus(updates.linkedin) === 'LinkedIN profile') {
        const { data: node } = await supabase.from('all_org_nodes').select('name, node_id').eq('node_id', nodeId).single()
        if (node) {
            try {
                await triggerCandidateRefresh([{ id: updates.matched_candidate_id || `node-${nodeId}`, name: node.name, linkedin: updates.linkedin }], 'System (OrgChart Update)')
            } catch (err) {
                console.error('[OrgChart Update] Failed to trigger candidate refresh webhook:', err)
            }
        }
    }

    revalidatePath('/org-chart')
}

export async function moveOrgNode(nodeId: string, newParentId: string | null, newParentName: string, hasChildren: boolean) {
    try {
        // 1. Fetch current node details
        const { data: node, error: fetchErr } = await supabase
            .from('all_org_nodes')
            .select('*')
            .eq('node_id', nodeId)
            .single()

        if (fetchErr || !node) throw new Error('Node not found')

        // 2. If it has children, leave a (Vacant) node behind in the old position
        if (hasChildren) {
            const { error: insertErr } = await supabase
                .from('all_org_nodes')
                .insert({
                    upload_id: node.upload_id,
                    name: '(Vacant)',
                    title: node.title,
                    parent_name: node.parent_name,
                    parent_node_id: node.parent_node_id ?? null,
                    is_verified: false
                })

            if (insertErr) {
                console.error('Error creating vacant node during move:', insertErr)
                throw insertErr
            }
        }

        // 3. Move the target node to the new parent — store both id (authoritative)
        //    and name (fallback for legacy rows / human readability)
        const { error: moveErr } = await supabase
            .from('all_org_nodes')
            .update({ parent_node_id: newParentId, parent_name: newParentName })
            .eq('node_id', nodeId)

        if (moveErr) throw moveErr

        revalidatePath('/org-chart')
        return { success: true }
    } catch (err) {
        console.error('Error moving org node:', err)
        throw err
    }
}

export async function bulkCreateOrgProfiles(uploadId: string) {
    try {
        // 1. Fetch all unmatched nodes for this upload
        const { data: nodes, error: nodesError } = await supabase
            .from('all_org_nodes')
            .select('node_id, name, title, linkedin')
            .eq('upload_id', uploadId)
            .is('matched_candidate_id', null)

        if (nodesError) throw nodesError
        if (!nodes || nodes.length === 0) return { success: true, count: 0 }

        // Fetch upload details to get Company Master name
        const { data: uploadData } = await supabase
            .from('org_chart_uploads')
            .select('company_name')
            .eq('upload_id', uploadId)
            .single()

        const masterCompany = uploadData?.company_name || 'Unknown'

        const count = nodes.length

        // 2. Reserve Candidate IDs
        const { data: idRange, error: rpcError } = await supabase.rpc('reserve_candidate_ids', { batch_size: count })
        if (rpcError || !idRange || idRange.length === 0) throw new Error('ID Reservation Failed')

        const startId = idRange[0].start_id
        const candidatesToRefresh: { id: string, name: string, linkedin: string }[] = []

        // 3. Prepare Batch Data
        const candidateProfiles = nodes.map((node: any, index: number) => {
            const numericId = startId + index
            const newId = `C${numericId.toString().padStart(5, '0')}`

            if (node.linkedin && getCheckedStatus(node.linkedin) === 'LinkedIN profile') {
                candidatesToRefresh.push({ id: newId, name: node.name, linkedin: node.linkedin })
            }

            return {
                candidate_id: newId,
                name: node.name,
                linkedin: node.linkedin || null,
                checked: getCheckedStatus(node.linkedin),
                created_date: new Date().toISOString(),
                modify_date: new Date().toISOString()
            }
        })

        const candidateEnhancements = nodes.map((node: any, index: number) => {
            const numericId = startId + index
            const newId = `C${numericId.toString().padStart(5, '0')}`
            return {
                candidate_id: newId,
                name: node.name,
                linkedin_url: node.linkedin || null,
                education_summary: node.title ? `Target Position: ${node.title}` : null
            }
        })

        const { error: pError } = await supabase.from('Candidate Profile').insert(candidateProfiles)
        if (pError) throw pError

        const { error: eError } = await supabase.from('candidate_profile_enhance').insert(candidateEnhancements)
        if (eError) throw eError

        // Prepare and insert backgrounds (experiences) for non-LinkedIn users
        const directExperiences = nodes.map((node: any, index: number) => {
            const numericId = startId + index
            const newId = `C${numericId.toString().padStart(5, '0')}`

            if (!node.linkedin) {
                return {
                    candidate_id: newId,
                    name: node.name,
                    company: masterCompany,
                    position: node.title || 'Unknown Position',
                    start_date: null,
                    end_date: null,
                    is_current_job: 'Current',
                    is_primary_current: true,
                    row_status: 'Active'
                }
            }
            return null
        }).filter(Boolean)

        if (directExperiences.length > 0) {
            const { error: expError } = await supabase.from('candidate_experiences').insert(directExperiences)
            if (expError) {
                console.error('[BulkCreate] Experience Error:', expError)
                // Non-blocking but log it
            }
        }

        // 5. Update Org Nodes to link them
        for (let i = 0; i < nodes.length; i++) {
            const newId = candidateProfiles[i].candidate_id
            await supabase.from('all_org_nodes').update({ matched_candidate_id: newId }).eq('node_id', nodes[i].node_id)
        }

        // 6. Trigger Webhook for all qualifying candidates
        if (candidatesToRefresh.length > 0) {
            try {
                await triggerCandidateRefresh(candidatesToRefresh, 'System (OrgChart Bulk)')
            } catch (err) {
                console.error('[BulkCreate] Failed to trigger candidate refresh webhook:', err)
            }
        }

        revalidatePath('/org-chart')
        return { success: true, count, webhookCount: candidatesToRefresh.length }

    } catch (err: any) {
        console.error('[BulkCreate] Error:', err)
        throw err
    }
}

/**
 * Creates a single profile from an OrgChart node in the background.
 */
export async function createSingleOrgProfile(nodeId: string) {
    try {
        // 1. Fetch Node Data
        const { data: node, error: nodeError } = await supabase
            .from('all_org_nodes')
            .select('*')
            .eq('node_id', nodeId)
            .single()

        if (nodeError || !node) throw new Error('Node not found')
        if (node.matched_candidate_id) throw new Error('Candidate already matched')

        // 2. Fetch Master Company Name
        const { data: uploadData } = await supabase
            .from('org_chart_uploads')
            .select('company_name')
            .eq('upload_id', node.upload_id)
            .single()

        const masterCompany = uploadData?.company_name || 'Unknown'

        // 3. Reserve Candidate ID
        const { data: idRange, error: rpcError } = await supabase.rpc('reserve_candidate_ids', { batch_size: 1 })
        if (rpcError || !idRange || idRange.length === 0) throw new Error('ID Reservation Failed')

        const numericId = idRange[0].start_id
        const newCandidateId = `C${numericId.toString().padStart(5, '0')}`
        const now = new Date().toISOString()

        // 4. Prepare Data
        const profileData = {
            candidate_id: newCandidateId,
            name: node.name,
            linkedin: node.linkedin || null,
            checked: getCheckedStatus(node.linkedin),
            created_date: now,
            modify_date: now
        }

        const enhanceData = {
            candidate_id: newCandidateId,
            name: node.name,
            current_position: node.title || null,
            current_company: masterCompany,
            linkedin_url: node.linkedin || null,
            education_summary: node.title ? `Target Position: ${node.title}` : null
        }

        // 5. Database Pipeline
        // Profile
        const { error: pError } = await supabase.from('Candidate Profile').insert(profileData)
        if (pError) throw pError

        // Enhance
        await supabase.from('candidate_profile_enhance').insert(enhanceData)

        // Experiences (Only if NO LinkedIn)
        let mode: 'n8n' | 'direct' = 'direct'
        if (!node.linkedin) {
            const expData = {
                candidate_id: newCandidateId,
                name: node.name,
                company: masterCompany,
                position: node.title || 'Unknown Position',
                start_date: null,
                end_date: null,
                is_current_job: 'Current',
                is_primary_current: true,
                row_status: 'Active'
            }
            await supabase.from('candidate_experiences').insert(expData)
        } else if (getCheckedStatus(node.linkedin) === 'LinkedIN profile') {
            // Trigger Webhook
            try {
                await triggerCandidateRefresh([{ id: newCandidateId, name: node.name, linkedin: node.linkedin }], 'System (OrgChart Single Create)')
            } catch (err) {
                console.error('[CreateSingle] Failed to trigger candidate refresh webhook:', err)
            }
            mode = 'n8n'
        }

        // 6. Link Node to Candidate
        await supabase.from('all_org_nodes').update({ matched_candidate_id: newCandidateId }).eq('node_id', nodeId)

        revalidatePath('/org-chart')
        return { success: true, candidateId: newCandidateId, mode }

    } catch (err: any) {
        console.error('[CreateSingle] Error:', err)
        throw err
    }
}

export async function importOrgChart(uploadId: string, companyName: string, fileName: string, publicUrl: string, notes: string = '', branchName: string = '') {
    try {
        console.log(`[ImportOrg] Starting processing for Upload ID: ${uploadId}, Company: ${companyName}`)

        // 1. Lookup company_id
        let companyId = null
        if (companyName) {
            // Check Variation first (as requested by user)
            const { data: variation } = await supabase
                .from('company_variation')
                .select('company_id')
                .ilike('variation_name', companyName.trim())
                .maybeSingle()
            
            if (variation) {
                companyId = variation.company_id
                console.log(`[ImportOrg] Found matching company_id from variation: ${companyId}`)
            } else {
                // AUTO-CREATE: Find next IDs for both tables
                const [{ data: masterMax }, { data: variationMax }] = await Promise.all([
                    supabase.from('company_master').select('company_id').order('company_id', { ascending: false }).limit(1).maybeSingle(),
                    supabase.from('company_variation').select('variation_id').order('variation_id', { ascending: false }).limit(1).maybeSingle()
                ])
                
                const nextMasterId = (Number(masterMax?.company_id) || 0) + 1
                const nextVariationId = (Number(variationMax?.variation_id) || 0) + 1
                
                console.log(`[ImportOrg] Generating new IDs: Master=${nextMasterId}, Variation=${nextVariationId}`)

                // A. Insert into company_master
                const { error: masterErr } = await supabase
                    .from('company_master')
                    .insert({
                        company_id: nextMasterId,
                        company_master: companyName.trim()
                    })
                
                if (masterErr) {
                    console.error('[ImportOrg] Failed to create master record:', masterErr)
                    throw new Error(`Master creation failed: ${masterErr.message}`)
                }

                // B. Insert into company_variation
                const { error: variationErr } = await supabase
                    .from('company_variation')
                    .insert({
                        variation_id: nextVariationId,
                        company_id: nextMasterId,
                        variation_name: companyName.trim(),
                        company_master_name: companyName.trim()
                    })
                
                if (variationErr) {
                    console.error('[ImportOrg] Failed to create variation record:', variationErr)
                    // If variation fails but master succeeded, we still have a master ID 
                    // but it's better to fail the whole thing to keep it consistent
                    throw new Error(`Variation creation failed: ${variationErr.message}`)
                }

                companyId = nextMasterId
                console.log(`[ImportOrg] Created new company with ID: ${companyId}`)
            }
        }

        // 2. Track in Database BEFORE triggering Webhook
        const { error: dbError } = await supabase
            .from('org_chart_uploads')
            .insert({
                upload_id: uploadId,
                company_name: companyName,
                company_id: companyId,
                chart_file: publicUrl,
                branch_name: branchName?.trim() || null,
                notes: notes || null,
                status: 'Processing',
                modify_date: new Date().toISOString()
            })

        if (dbError) {
            console.error('[ImportOrg] DB Insert Error:', dbError)
            throw new Error(`Failed to track upload in database: ${dbError.message}`)
        }

        // 3. Trigger Webhook
        const config = await getN8nUrl('OrgChart Workflow')
        if (config) {
            const payload = {
                upload_id: uploadId,
                company_master: companyName,
                company_id: companyId, // Added company_id to payload
                image_filename: publicUrl
            }

            console.log('[ImportOrg] Triggering Webhook:', config.url)
            
            // Add a 10s timeout to prevent UI from hanging if n8n is slow or unresponsive
            const controller = new AbortController()
            const timeoutId = setTimeout(() => controller.abort(), 10000)

            try {
                const response = await fetch(config.url, {
                    method: config.method,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                })
                clearTimeout(timeoutId)

                if (!response.ok) {
                    console.error('[ImportOrg] Webhook Failed:', response.status)
                }
            } catch (fetchErr: any) {
                clearTimeout(timeoutId)
                if (fetchErr.name === 'AbortError') {
                    console.warn('[ImportOrg] Webhook trigger timed out (10s), but assumed received by n8n.')
                } else {
                    console.error('[ImportOrg] Webhook fetch error:', fetchErr)
                }
            }
        } else {
            console.warn('[ImportOrg] Webhook "OrgChart Workflow" not configured')
        }

        revalidatePath('/org-chart')
        return { success: true, uploadId, fileName }

    } catch (err: any) {
        console.error('[ImportOrg] Error:', err)
        return { success: false, error: err.message }
    }
}

export type OrgChartProfileCard = {
    candidate_id: string
    name: string
    photo_url: string | null
    linkedin: string | null
    age: number | null
    nationality: string | null
    position: string | null
    company: string | null
    location: string | null
    rating: string | null
    education: string | null
    experience_history: string[]
    is_ex_central: boolean
    ex_central_bu: string | null
}

/**
 * Enriches a set of matched org-chart candidate_ids with the extra fields the
 * "Short Profile" PPTX card needs (nationality, location, age, education, rating,
 * experience history) that aren't part of the lightweight OrgNodeV2 shape used
 * by the interactive chart. Mirrors the same query pattern as the JR/AI Search
 * report cards (export-jr-report.ts) so the exported card looks identical.
 */
export async function getOrgChartProfileCards(candidateIds: string[]): Promise<OrgChartProfileCard[]> {
    if (!candidateIds.length) return []

    const [profilesRes, expRes, enhanceRes] = await Promise.all([
        supabase
            .from('Candidate Profile')
            .select('candidate_id, name, photo, linkedin, age, nationality, candidate_status')
            .in('candidate_id', candidateIds),
        supabase
            .from('candidate_experiences')
            .select('candidate_id, position, company, company_id, country, start_date, end_date, is_current_job, is_primary_current')
            .in('candidate_id', candidateIds),
        supabase
            .from('candidate_profile_enhance')
            .select('candidate_id, education_summary')
            .in('candidate_id', candidateIds),
    ])

    const profileMap = new Map<string, any>((profilesRes.data ?? []).map((p: any) => [p.candidate_id, p]))
    const expByCandidate = groupExperiencesByCandidate((expRes.data ?? []) as ExperienceRow[])
    const enhanceMap = new Map<string, any>((enhanceRes.data ?? []).map((e: any) => [e.candidate_id, e]))

    const companyIds = [...new Set(
        candidateIds.flatMap((cId) => {
            const exps = expByCandidate.get(cId) ?? []
            const primary = pickPrimaryExperience(exps)
            return primary?.company_id != null ? [(primary as any).company_id as number] : []
        })
    )]

    const companyMasterRes = companyIds.length
        ? await supabase.from('company_master').select('company_id, rating').in('company_id', companyIds)
        : { data: [] as any[] }
    const companyMap = new Map<number, any>((companyMasterRes.data ?? []).map((c: any) => [c.company_id, c]))

    const { data: empRecords } = await supabase
        .from('employment_record')
        .select('candidate_id, bu, resign_date')
        .in('candidate_id', candidateIds)
        .order('resign_date', { ascending: false, nullsFirst: false })
    const exCentralBuMap = new Map<string, string>()
    ;(empRecords || []).forEach((e: any) => {
        if (e.candidate_id && e.bu && !exCentralBuMap.has(e.candidate_id)) exCentralBuMap.set(e.candidate_id, e.bu)
    })

    return candidateIds.map((cId) => {
        const profile = profileMap.get(cId) ?? {}
        const exps = expByCandidate.get(cId) ?? []
        const latest = pickPrimaryExperience(exps) as (ExperienceRow & { company_id?: number }) | undefined
        const company = latest?.company_id != null ? companyMap.get(latest.company_id as number) : null
        const enhance = enhanceMap.get(cId)

        return {
            candidate_id: cId,
            name: profile.name ?? cId,
            photo_url: profile.photo ?? null,
            linkedin: profile.linkedin ?? null,
            age: profile.age ?? null,
            nationality: profile.nationality ?? null,
            position: latest?.position ?? null,
            company: latest?.company ?? null,
            location: latest?.country ?? null,
            rating: company?.rating ?? null,
            education: formatEducationHeadline(enhance?.education_summary) || null,
            experience_history: formatExperienceHistory(exps, 5),
            is_ex_central: Array.isArray(profile.candidate_status) && profile.candidate_status.includes('Ex-Central'),
            ex_central_bu: exCentralBuMap.get(cId) || null,
        }
    })
}

/**
 * Wipes all_org_nodes for this upload and re-triggers the n8n OrgChart Workflow against
 * the given PDF url (which may be a brand-new file, or the chart's own existing chart_file
 * when just re-scanning the same PDF for a missed extraction). Shared by replaceOrgChartPdf's
 * 'reextract' mode and reextractOrgChartFromExistingPdf.
 */
async function runReextraction(uploadId: string, chartFileUrl: string, companyName: string, companyId: number | null) {
    const { error: wipeErr } = await supabase
        .from('all_org_nodes')
        .delete()
        .eq('upload_id', uploadId)

    if (wipeErr) return { success: false, error: `Failed to clear old nodes: ${wipeErr.message}` }

    const config = await getN8nUrl('OrgChart Workflow')
    if (config) {
        const payload = {
            upload_id: uploadId,
            company_master: companyName,
            company_id: companyId,
            image_filename: chartFileUrl
        }

        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), 10000)
        try {
            const response = await fetch(config.url, {
                method: config.method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: controller.signal
            })
            clearTimeout(timeoutId)
            if (!response.ok) {
                console.error('[Reextract] Webhook Failed:', response.status)
            }
        } catch (fetchErr: any) {
            clearTimeout(timeoutId)
            if (fetchErr.name === 'AbortError') {
                console.warn('[Reextract] Webhook trigger timed out (10s), but assumed received by n8n.')
            } else {
                console.error('[Reextract] Webhook fetch error:', fetchErr)
            }
        }
    } else {
        console.warn('[Reextract] Webhook "OrgChart Workflow" not configured')
    }

    revalidatePath('/org-chart')
    revalidatePath(`/org-chart-v2/${uploadId}`)
    return { success: true }
}

/**
 * Replaces the source PDF of an existing org chart.
 * mode = 'pdf_only'  -> just swaps chart_file, all_org_nodes untouched (verified nodes stay verified)
 * mode = 'reextract' -> swaps chart_file AND wipes all_org_nodes, re-triggers n8n extraction on the same
 *                       upload_id. Since we cannot reliably diff old vs new nodes by name alone, every
 *                       node (including previously verified ones) starts over in the verify queue.
 */
export async function replaceOrgChartPdf(
    uploadId: string,
    publicUrl: string,
    mode: 'pdf_only' | 'reextract'
) {
    if (!uploadId || !publicUrl) return { success: false, error: 'Missing data' }

    const { data: upload, error: fetchErr } = await supabase
        .from('org_chart_uploads')
        .select('company_name, company_id')
        .eq('upload_id', uploadId)
        .single()

    if (fetchErr || !upload) {
        return { success: false, error: 'Org chart not found' }
    }

    if (mode === 'pdf_only') {
        const { error } = await supabase
            .from('org_chart_uploads')
            .update({ chart_file: publicUrl, modify_date: new Date().toISOString() })
            .eq('upload_id', uploadId)

        if (error) return { success: false, error: error.message }
        revalidatePath('/org-chart')
        revalidatePath(`/org-chart-v2/${uploadId}`)
        return { success: true }
    }

    // mode === 'reextract'
    const { error: updateErr } = await supabase
        .from('org_chart_uploads')
        .update({ chart_file: publicUrl, status: 'Processing', modify_date: new Date().toISOString() })
        .eq('upload_id', uploadId)

    if (updateErr) return { success: false, error: updateErr.message }

    return runReextraction(uploadId, publicUrl, upload.company_name, upload.company_id)
}

/**
 * Re-scans the CURRENT chart_file (no new upload) — for when the AI missed people the
 * first time and re-running extraction on the exact same PDF might catch them. Wipes
 * all_org_nodes and re-triggers n8n the same way as replaceOrgChartPdf's reextract mode.
 */
export async function reextractOrgChartFromExistingPdf(uploadId: string) {
    if (!uploadId) return { success: false, error: 'Missing upload id' }

    const { data: upload, error: fetchErr } = await supabase
        .from('org_chart_uploads')
        .select('company_name, company_id, chart_file')
        .eq('upload_id', uploadId)
        .single()

    if (fetchErr || !upload) return { success: false, error: 'Org chart not found' }
    if (!upload.chart_file) return { success: false, error: 'This chart has no PDF on file to re-scan' }

    const { error: updateErr } = await supabase
        .from('org_chart_uploads')
        .update({ status: 'Processing', modify_date: new Date().toISOString() })
        .eq('upload_id', uploadId)

    if (updateErr) return { success: false, error: updateErr.message }

    return runReextraction(uploadId, upload.chart_file, upload.company_name, upload.company_id)
}

export async function fetchOrgChartData(uploadId: string) {
    const { data: nodes, error } = await supabase
        .from('all_org_nodes')
        .select('*')
        .eq('upload_id', uploadId)

    if (error) throw error
    if (!nodes || nodes.length === 0) return null

    // 1. Fetch upload info to get company name
    const { data: upload } = await supabase.from('org_chart_uploads').select('company_name').eq('upload_id', uploadId).single()
    const chartCompany = upload?.company_name || ''

    const candidateIds = nodes
        .filter((n: any) => n.matched_candidate_id)
        .map((n: any) => n.matched_candidate_id?.trim())
        .filter(Boolean)

    const candidateNames = nodes
        .map((n: any) => n.name?.trim())
        .filter(Boolean)

    const idMap = new Map<string, any>()
    const nameMap = new Map<string, any>()

    const candidates = await fetchCandidatesRobust(candidateIds, candidateNames)

    console.log(`[OrgChart] fetchOrgChartData: Matches found in DB: ${candidates.length}`)

    candidates.forEach((c: any) => {
        const cId = c.candidate_id?.trim().toUpperCase();
        const cName = c.name?.trim().toLowerCase();
        if (cId) idMap.set(cId, c)
        if (cName) nameMap.set(cName, c)
    })

    // 3. Fetch candidate CURRENT experiences for comparison
    const experienceMap = new Map<string, any>()
    if (candidateIds.length > 0) {
        const { data: experiences } = await supabase
            .from('candidate_experiences')
            .select('candidate_id, company_id, company, position, is_current_job, start_date, end_date, country, is_primary_current')
            .in('candidate_id', candidateIds)

        if (experiences) {
            const byCandidate = groupExperiencesByCandidate(experiences as ExperienceRow[])
            candidateIds.forEach((id: string) => {
                const current = pickPrimaryExperience(byCandidate.get(id) ?? [])
                if (current) experienceMap.set(id, current)
            })
        }
    }

    const nodeMap = new Map<string, OrgNode>()
    const rawData = nodes.map((n: any) => {
        const targetId = n.matched_candidate_id?.trim().toUpperCase()
        const targetName = n.name?.trim().toLowerCase()

        let candidate = targetId ? idMap.get(targetId) : null
        if (!candidate && targetName) {
            candidate = nameMap.get(targetName)
        }

        const chartCoId = upload?.company_id || ''
        let matchStatus: 'matched' | 'mismatch_company' | 'mismatch_position' | 'n8n_processing' | 'unmapped' = 'unmapped'
        let currentExp = null

        if (candidate) {
            currentExp = experienceMap.get(candidate.candidate_id)
            if (currentExp) {
                const candCoId = currentExp.company_id || ''
                const candPosition = currentExp.position?.toLowerCase() || ''
                const nodeTitle = n.title?.toLowerCase() || ''

                // 1. Check Company Match (Standard for RED)
                if (candCoId && chartCoId && candCoId !== chartCoId) {
                    matchStatus = 'mismatch_company'
                } else if (candPosition === nodeTitle) {
                    matchStatus = 'matched'
                } else {
                    // Position mismatch or missing CoId compare
                    matchStatus = 'mismatch_position'
                }
            } else {
                // No current exp data in CG-ERS
                matchStatus = n.linkedin ? 'n8n_processing' : 'unmapped'
            }
        }

        const nodeObj: OrgNode = {
            ...n,
            candidate_photo: candidate?.photo || null,
            candidate_id: candidate?.candidate_id || null,
            linkedin: candidate?.linkedin || n.linkedin || null,
            checked: candidate?.checked || null,
            is_verified: n.is_verified || 'FALSE',
            // --- FINAL 5-COLOR LOGIC ---
            // Green: Verified (TRUE) or Matched (System)
            // Red: Mismatch Company
            // Yellow: Unverified (FALSE / Mismatch Position / No Data)
            // White: Unmapped
            match_status: (n.is_verified === 'TRUE' || matchStatus === 'matched') ? 'matched' : 
                          (matchStatus === 'mismatch_company' || n.is_verified === 'NOT_MATCH') ? 'mismatch_company' :
                          (candidate || n.linkedin) ? 'mismatch_position' : 'unmapped',
            current_experience: currentExp,
            children: []
        }
        nodeMap.set(n.name, nodeObj)
        return nodeObj
    })

    const rootNodes: OrgNode[] = []
    rawData.forEach((node: any) => {
        if (!node.parent_name || node.parent_name.trim() === '') {
            rootNodes.push(node)
        } else {
            const parent = nodeMap.get(node.parent_name)
            if (parent) {
                parent.children = parent.children || []
                parent.children.push(node)
            } else {
                rootNodes.push(node)
            }
        }
    })

    if (rootNodes.length === 1) return rootNodes[0]
    if (rootNodes.length > 1) {
        return {
            node_id: 'root-wrapper',
            name: 'Organization',
            title: 'Chart',
            parent_name: null,
            matched_candidate_id: null,
            children: rootNodes
        }
    }
    return null
}

// ==========================================
// UNMAPPED CANDIDATES FEATURE
// ==========================================

export async function getUnmappedCompanyCandidates(companyId: string, uploadId: string) {
    // 1. Get all employees currently at this company
    const { data: experiences, error: expError } = await supabase
        .from('candidate_experiences')
        .select('candidate_id, position')
        .eq('company_id', companyId)
        .eq('is_current_job', 'Current')

    if (expError || !experiences || experiences.length === 0) return []

    // 2. Get all matched candidates currently in the org chart
    const { data: orgNodes, error: orgError } = await supabase
        .from('all_org_nodes')
        .select('matched_candidate_id')
        .eq('upload_id', uploadId)
        .not('matched_candidate_id', 'is', null)

    const mappedIds = new Set(orgNodes?.map((n: any) => n.matched_candidate_id) || [])

    // 3. Filter out mapped candidates
    const unmappedExperiences = experiences.filter((exp: any) => !mappedIds.has(exp.candidate_id))
    if (unmappedExperiences.length === 0) return []

    // Distinct IDs
    const unmappedIds = Array.from(new Set(unmappedExperiences.map((exp: any) => exp.candidate_id)))

    // 4. Fetch Candidate Profiles
    const { data: profiles } = await supabase
        .from('Candidate Profile')
        .select('candidate_id, name, linkedin, photo')
        .in('candidate_id', unmappedIds)

    // 5. Combine profile info with position
    return profiles?.map((p: any) => {
        const exp = unmappedExperiences.find((e: any) => e.candidate_id === p.candidate_id)
        return {
            candidate_id: p.candidate_id,
            name: p.name,
            linkedin: p.linkedin,
            photo: p.photo,
            current_position: exp?.position
        }
    }) || []
}

export async function addUnmappedCandidateToOrgChart(uploadId: string, candidateId: string, name: string, title?: string, linkedin?: string) {
    // We need to generate a node_id if 'id' is generated locally?
    // Actually all_org_nodes has UUID default for node_id, so inserting is enough.
    const { error } = await supabase
        .from('all_org_nodes')
        .insert({
            upload_id: uploadId,
            matched_candidate_id: candidateId,
            name: name,
            title: title || 'Added from CG-ERS',
            parent_name: null, // Puts them at the root level of the diagram
            linkedin: linkedin || null
        })

    if (error) {
        console.error('Error adding unmapped candidate:', error)
        throw error
    }
    
    revalidatePath('/org-chart')
    return { success: true }
}

export async function getCandidateOrgCharts(candidateId: string) {
    if (!candidateId) return []
    
    // 1. Get nodes
    const { data: nodes } = await supabase
        .from('all_org_nodes')
        .select('upload_id')
        .eq('matched_candidate_id', candidateId)
        
    if (!nodes || nodes.length === 0) return []
    
    const uploadIds = Array.from(new Set(nodes.map((n: any) => n.upload_id)))
    
    // 2. Get uploads
    const { data: uploads } = await supabase
        .from('org_chart_uploads')
        .select('upload_id, company_name, company_id, chart_logo')
        .in('upload_id', uploadIds)

    if (!uploads || uploads.length === 0) return []

    // 3. Get logos
    const companyIds = Array.from(new Set(uploads.map((u: any) => u.company_id).filter(Boolean)))

    const logos = new Map<string, string>()
    if (companyIds.length > 0) {
        const { data: comp } = await supabase
            .from('company_master')
            .select('company_id, company_logo')
            .in('company_id', companyIds)
        
        comp?.forEach((c: any) => {
            if (c.company_logo) logos.set(c.company_id, c.company_logo)
        })
    }

    return uploads.map((u: any) => ({
        upload_id: u.upload_id,
        company_name: u.company_name,
        company_logo: u.chart_logo || logos.get(u.company_id) || null
    }))
}

export async function getBulkCandidateOrgCharts(candidateIds: string[]) {
    if (!candidateIds || candidateIds.length === 0) return {}
    
    // 1. Get all nodes for these candidates
    const { data: nodes, error: nodeError } = await supabase
        .from('all_org_nodes')
        .select('upload_id, matched_candidate_id')
        .in('matched_candidate_id', candidateIds)
        
    if (nodeError || !nodes || nodes.length === 0) return {}
    
    const uploadIds = Array.from(new Set(nodes.map((n: any) => n.upload_id)))
    
    // 2. Get upload details
    const { data: uploads, error: uploadError } = await supabase
        .from('org_chart_uploads')
        .select('upload_id, company_name, company_id, chart_logo')
        .in('upload_id', uploadIds)

    if (uploadError || !uploads || uploads.length === 0) return {}

    // 3. Get logos
    const companyIds = Array.from(new Set(uploads.map((u: any) => u.company_id).filter(Boolean)))
    const logos = new Map<string, string>()
    if (companyIds.length > 0) {
        const { data: comp } = await supabase
            .from('company_master')
            .select('company_id, company_logo')
            .in('company_id', companyIds)
        
        comp?.forEach((c: any) => {
            if (c.company_logo) logos.set(c.company_id, c.company_logo)
        })
    }

    // 4. Map everything together
    const result: Record<string, any[]> = {}
    
    // Initialize result with empty arrays for all requested IDs
    candidateIds.forEach(id => { result[id] = [] })

    nodes.forEach((n: any) => {
        const upload = uploads.find((u: any) => u.upload_id === n.upload_id)
        if (upload && n.matched_candidate_id) {
            result[n.matched_candidate_id].push({
                upload_id: upload.upload_id,
                company_name: upload.company_name,
                company_logo: upload.chart_logo || logos.get(upload.company_id) || null
            })
        }
    })

    return result
}

export async function createManualOrgChart(companyName: string, notes?: string, branchName?: string) {
    try {
        let companyId = null

        const { data: variation } = await supabase
            .from('company_variation')
            .select('company_id')
            .ilike('variation_name', companyName.trim())
            .maybeSingle()

        if (variation) {
            companyId = variation.company_id
        } else {
            const [{ data: masterMax }, { data: variationMax }] = await Promise.all([
                supabase.from('company_master').select('company_id').order('company_id', { ascending: false }).limit(1).maybeSingle(),
                supabase.from('company_variation').select('variation_id').order('variation_id', { ascending: false }).limit(1).maybeSingle()
            ])
            const nextMasterId = (Number(masterMax?.company_id) || 0) + 1
            const nextVariationId = (Number(variationMax?.variation_id) || 0) + 1

            await supabase.from('company_master').insert({ company_id: nextMasterId, company_master: companyName.trim() })
            await supabase.from('company_variation').insert({ variation_id: nextVariationId, company_id: nextMasterId, variation_name: companyName.trim(), company_master_name: companyName.trim() })
            companyId = nextMasterId
        }

        const uploadId = 'manual' + Math.random().toString(16).slice(2, 8)
        const { error } = await supabase.from('org_chart_uploads').insert({
            upload_id: uploadId,
            company_name: companyName.trim(),
            company_id: companyId,
            chart_file: '',
            branch_name: branchName?.trim() || null,
            notes: notes || null,
            status: 'Active',
            modify_date: new Date().toISOString()
        })
        if (error) throw error

        revalidatePath('/org-chart')
        return { success: true, uploadId }
    } catch (err: any) {
        console.error('[CreateManualOrg] Error:', err)
        return { success: false, error: err.message }
    }
}

export async function cloneOrgAsSubtree(targetUploadId: string, sourceUploadId: string, parentNodeName: string | null) {
    try {
        const [{ data: sourceNodes, error }, { data: sourceUpload }] = await Promise.all([
            supabase.from('all_org_nodes').select('name, title, parent_name, matched_candidate_id, linkedin').eq('upload_id', sourceUploadId),
            supabase.from('org_chart_uploads').select('company_name, branch_name').eq('upload_id', sourceUploadId).single()
        ])

        if (error || !sourceNodes || sourceNodes.length === 0)
            return { success: false, error: 'Source org has no nodes' }

        // Build header node name from source upload
        const headerName = sourceUpload?.branch_name
            ? `${sourceUpload.company_name} — ${sourceUpload.branch_name}`
            : (sourceUpload?.company_name || 'Cloned Org')

        // Insert header group node first
        const { error: headerErr } = await supabase.from('all_org_nodes').insert({
            upload_id: targetUploadId,
            name: headerName,
            title: sourceUpload?.branch_name || sourceUpload?.company_name || '',
            parent_name: parentNodeName,
            matched_candidate_id: null,
            linkedin: null,
            is_verified: 'FALSE',
            is_group_node: true
        })
        if (headerErr) throw headerErr

        // Clone source nodes: root's parent becomes header node
        const newNodes = sourceNodes.map((n: any) => ({
            upload_id: targetUploadId,
            name: n.name,
            title: n.title,
            parent_name: (!n.parent_name) ? headerName : n.parent_name,
            matched_candidate_id: n.matched_candidate_id || null,
            linkedin: n.linkedin || null,
            is_verified: 'FALSE',
            is_group_node: false
        }))

        const { error: insertError } = await supabase.from('all_org_nodes').insert(newNodes)
        if (insertError) throw insertError

        revalidatePath('/org-chart')
        return { success: true, count: newNodes.length + 1 }
    } catch (err: any) {
        console.error('[CloneOrgAsSubtree] Error:', err)
        return { success: false, error: err.message }
    }
}

export async function toggleGroupNode(nodeId: string, isGroupNode: boolean) {
    const { error } = await supabase
        .from('all_org_nodes')
        .update({ is_group_node: isGroupNode })
        .eq('node_id', nodeId)

    if (error) return { success: false, error: error.message }
    revalidatePath('/org-chart')
    return { success: true }
}

export async function bulkAddParsedNodes(
    uploadId: string,
    nodes: { name: string; title: string | null; parent_name: string | null; is_group_node?: boolean }[]
) {
    if (!uploadId || !nodes.length) return { success: false, error: 'Missing data' }
    const rows = nodes.map(n => ({
        upload_id: uploadId,
        name: n.name,
        title: n.title,
        parent_name: n.parent_name,
        matched_candidate_id: null,
        linkedin: null,
        is_verified: 'FALSE',
        is_group_node: n.is_group_node ?? false
    }))
    const { error } = await supabase.from('all_org_nodes').insert(rows)
    if (error) return { success: false, error: error.message }
    revalidatePath('/org-chart')
    return { success: true, count: rows.length }
}

export async function deleteOrgChart(uploadId: string) {
    if (!uploadId) return { success: false, error: 'Upload ID is required' }

    const { data: prevUpload } = await supabase
        .from('org_chart_uploads')
        .select('chart_logo')
        .eq('upload_id', uploadId)
        .single()

    // First delete nodes (though cascade might do this, being explicit is safe)
    const { error: nodesError } = await supabase
        .from('all_org_nodes')
        .delete()
        .eq('upload_id', uploadId)
    if (nodesError) {
        console.error('[DeleteOrgChart] Error clearing nodes:', nodesError)
        return { success: false, error: 'Failed to clear org chart nodes' }
    }

    // Then delete the upload record
    const { error: uploadError } = await supabase
        .from('org_chart_uploads')
        .delete()
        .eq('upload_id', uploadId)
    if (uploadError) {
        console.error('[DeleteOrgChart] Error deleting upload:', uploadError)
        return { success: false, error: 'Failed to delete org chart upload' }
    }

    await removeOwnedLogoFile(prevUpload?.chart_logo).catch(() => {})

    revalidatePath('/org-chart')
    // Also revalidate candidate details list just in case
    revalidatePath('/candidates/[id]', 'page')
    
    return { success: true }
}

export async function getCandidateExperiences(candidateId: string) {
    if (!candidateId) return []
    const { data, error } = await supabase
        .from('candidate_experiences')
        .select('position, company, is_current_job, is_primary_current')
        .eq('candidate_id', candidateId)
        .order('is_primary_current', { ascending: false }) // Primary pick first, then Current jobs
        .order('is_current_job', { ascending: false })
    
    if (error) {
        console.error('[GetExperiences] Error:', error)
        return []
    }
    return data
}

export async function assignCandidateToOrgChart({
    candidateId,
    uploadId,
    parentName,
    position,
    name,
    linkedin
}: {
    candidateId: string
    uploadId: string
    parentName: string | null
    position: string
    name: string
    linkedin: string | null
}) {
    try {
        const { error } = await supabase
            .from('all_org_nodes')
            .insert({
                upload_id: uploadId,
                name: name,
                title: position,
                parent_name: parentName,
                matched_candidate_id: candidateId,
                linkedin: linkedin || null
            })

        if (error) throw error

        revalidatePath('/org-chart')
        revalidatePath(`/candidates/${candidateId}`)
        return { success: true }
    } catch (err: any) {
        console.error('[AssignCandidate] Error:', err)
        return { success: false, error: err.message }
    }
}

export async function getOrgChartNodesBrief(uploadId: string) {
    if (!uploadId) return []
    const { data, error } = await supabase
        .from('all_org_nodes')
        .select('node_id, name, title')
        .eq('upload_id', uploadId)
        .order('name', { ascending: true })
        
    if (error) {
        console.error('[GetNodesBrief] Error:', error)
        return []
    }
    return data 
}

export async function verifyOrgNode(nodeId: string, status: 'TRUE' | 'NOT_MATCH') {
    const { error } = await supabase
        .from('all_org_nodes')
        .update({ is_verified: status })
        .eq('node_id', nodeId);

    if (error) {
        console.error('[VerifyOrgNode] Error:', error);
        return { success: false, error: error.message };
    }

    revalidatePath(`/org-chart`);
    return { success: true };
}

export async function updateOrgUploadMeta(uploadId: string, fields: { company_name?: string; notes?: string; branch_name?: string; company_id?: number | null }) {
    const { error } = await supabase
        .from('org_chart_uploads')
        .update(fields)
        .eq('upload_id', uploadId)

    if (error) {
        console.error('[UpdateOrgMeta] Error:', error)
        return { success: false, error: error.message }
    }

    revalidatePath('/org-chart')
    return { success: true }
}

const EDITABLE_UPLOAD_FIELDS = ['company_name', 'branch_name', 'company_id', 'notes', 'modify_date', 'created_at'] as const
export type EditableUploadField = typeof EDITABLE_UPLOAD_FIELDS[number]

export async function updateOrgChartUploadField(uploadId: string, field: EditableUploadField, value: string | null) {
    if (!EDITABLE_UPLOAD_FIELDS.includes(field)) {
        return { success: false, error: 'Field is not editable' }
    }

    let parsedValue: string | number | null = value

    if (field === 'company_id') {
        parsedValue = value === '' || value === null ? null : Number(value)
        if (parsedValue !== null && Number.isNaN(parsedValue)) {
            return { success: false, error: 'company_id ต้องเป็นตัวเลข' }
        }
    }

    if ((field === 'modify_date' || field === 'created_at') && value === '') {
        parsedValue = null
    }

    const { error } = await supabase
        .from('org_chart_uploads')
        .update({ [field]: parsedValue })
        .eq('upload_id', uploadId)

    if (error) {
        console.error('[UpdateOrgChartUploadField] Error:', error)
        return { success: false, error: error.message }
    }

    revalidatePath('/org-chart')
    return { success: true }
}

export async function unlinkOrgNode(nodeId: string, uploadId: string) {
    const { error } = await supabase
        .from('all_org_nodes')
        .update({ 
            matched_candidate_id: null,
            is_verified: 'FALSE' 
        })
        .eq('node_id', nodeId);

    if (error) {
        console.error('[UnlinkOrgNode] Error:', error);
        return { success: false, error: error.message };
    }

    revalidatePath(`/org-chart`);
    return { success: true };
}


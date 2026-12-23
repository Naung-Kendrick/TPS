import React, { useState } from 'react';
import { supabase } from '../lib/supabase';
import { exportHouseholdExcel, printHouseholdPdf } from '../lib/householdPrint';
import { escapeLike, sanitizePostgrestOrValue } from '../lib/querySanitize';
import { Search, RotateCcw, CheckCircle2, X, Loader2, Printer, FileSpreadsheet } from 'lucide-react';
import EmptyState from './EmptyState';
import TpsScrollWrapper from './layout/TpsScrollWrapper';

// Convert Myanmar numerals to Arabic and calculate age from DOB string (format: day.month.year)
const myanmarToArabic = (str) => {
  if (!str) return null;
  const map = { '၀': '0', '၁': '1', '၂': '2', '၃': '3', '၄': '4', '၅': '5', '၆': '6', '၇': '7', '၈': '8', '၉': '9' };
  return str.replace(/[၀၁၂၃၄၅၆၇၈၉]/g, ch => map[ch] || ch);
};

const getAge = (dobStr) => {
  if (!dobStr) return null;
  const converted = myanmarToArabic(dobStr.trim());
  const parts = converted.split(/[.\/\-]/);
  if (parts.length < 3) return null;
  const day = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10);
  const year = parseInt(parts[2], 10);
  if (isNaN(day) || isNaN(month) || isNaN(year)) return null;
  const dob = new Date(year, month - 1, day);
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const monthDiff = today.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) age--;
  return age;
};

const Verification = ({ user }) => {
  const districtFilter = (user?.access_level !== 'central' && user?.allowed_districts?.length > 0)
    ? user.allowed_districts : null;
  const townshipFilter = ((user?.access_level === 'township' || user?.access_level === 'sub_township') && user?.allowed_townships?.length > 0)
    ? user.allowed_townships : null;
  const isViewOnly = user?.access_level === 'viewer' || user?.access_level === 'sub_township';
  const [formData, setFormData] = useState({
    household_no: '',
    name: '',
    fathers_name: '',
    ward: '',
    village: '',
    group: '',
    township: '',
    district: '',
    previous_id_region: '',
    previous_id_township: '',
    previous_id_type: '',
    previous_id_serial: ''
  });

  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [verifyError, setVerifyError] = useState(null);

  const [expandedRowId, setExpandedRowId] = useState(null);
  const [expandedHouseholdNo, setExpandedHouseholdNo] = useState(null);
  const [familyMembers, setFamilyMembers] = useState([]);
  const [familyLoading, setFamilyLoading] = useState(false);

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  // Highlight matching search terms in text
  const highlight = (text, ...terms) => {
    if (!text) return '-';
    const str = String(text);
    const active = terms.filter(t => t && t.trim() !== '');
    if (active.length === 0) return str;
    const escaped = active.map(t => t.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
    const parts = str.split(regex);
    if (parts.length === 1) return str;
    return parts.map((part, i) =>
      regex.test(part)
        ? <mark key={i} style={{ backgroundColor: '#DBEAFE', color: '#1D4ED8', fontWeight: '700', padding: '0 2px', borderRadius: '2px' }}>{part}</mark>
        : part
    );
  };

  const handleClear = () => {
    setFormData({
      household_no: '',
      name: '',
      fathers_name: '',
      ward: '',
      village: '',
      group: '',
      township: '',
      district: '',
      previous_id_region: '',
      previous_id_township: '',
      previous_id_type: '',
      previous_id_serial: ''
    });
    setResults(null);
    setHasSearched(false);
    setExpandedRowId(null);
    setExpandedHouseholdNo(null);
    setFamilyMembers([]);
    setVerifyError(null);
  };

  const handleVerify = async (e) => {
    e.preventDefault();
    setHasSearched(true);
    setExpandedRowId(null);
    setExpandedHouseholdNo(null);
    setFamilyMembers([]);
    
    const isAnyFieldFilled = Object.values(formData).some(val => val.trim() !== '');
    if (!isAnyFieldFilled) {
      setResults([]);
      return;
    }

    setLoading(true);
    setVerifyError(null);

    try {
      let query = supabase.from('households').select('*');
      if (townshipFilter) query = query.in('township', townshipFilter);
      else if (districtFilter) query = query.in('district', districtFilter);

      if (formData.household_no.trim()) {
        const raw = formData.household_no.trim();
        const normalized = sanitizePostgrestOrValue(raw.replace(/\s*-\s*/g, '-'));
        const spaced    = sanitizePostgrestOrValue(raw.replace(/\s*-\s*/g, ' - '));
        if (normalized) {
          if (normalized === spaced) {
            query = query.ilike('household_no', `%${normalized}%`);
          } else {
            query = query.or(`household_no.ilike.%${normalized}%,household_no.ilike.%${spaced}%`);
          }
        }
      }
      if (formData.name.trim()) query = query.ilike('name', `%${escapeLike(formData.name.trim())}%`);
      if (formData.fathers_name.trim()) query = query.ilike('fathers_name', `%${escapeLike(formData.fathers_name.trim())}%`);
      if (formData.ward.trim()) query = query.ilike('ward_village_group', `%${escapeLike(formData.ward.trim())}%`);
      if (formData.village.trim()) query = query.ilike('ward_village_group', `%${escapeLike(formData.village.trim())}%`);
      if (formData.group.trim()) query = query.ilike('ward_village_group', `%${escapeLike(formData.group.trim())}%`);
      if (!townshipFilter && formData.township.trim()) query = query.ilike('township', `%${escapeLike(formData.township.trim())}%`);
      if (!districtFilter && !townshipFilter && formData.district.trim()) query = query.ilike('district', `%${escapeLike(formData.district.trim())}%`);
      
      // Previous ID No. search (4 parts - each optional, searched independently)
      const prevRegion = escapeLike(formData.previous_id_region.trim());
      const prevTownship = escapeLike(formData.previous_id_township.trim());
      const prevType = escapeLike(formData.previous_id_type.trim());
      const prevSerial = escapeLike(formData.previous_id_serial.trim());
      if (prevRegion) query = query.ilike('previous_id_no', `%${prevRegion}%`);
      if (prevTownship) query = query.ilike('previous_id_no', `%${prevTownship}%`);
      if (prevType) query = query.ilike('previous_id_no', `%${prevType}%`);
      if (prevSerial) query = query.ilike('previous_id_no', `%${prevSerial}%`);

      const { data, error } = await query.limit(50);

      if (error) throw error;
      setResults(data || []);

    } catch (err) {
      console.error(err);
      const msg = err?.message || '';
      const isOffline = !navigator.onLine;
      setVerifyError({ message: msg, offline: isOffline });
    } finally {
      setLoading(false);
    }
  };

  const handleExportExcel = exportHouseholdExcel;
  const handlePrintPdf = printHouseholdPdf;


  const handleViewFamily = async (person) => {
    if (expandedRowId === person.id) {
      setExpandedRowId(null);
      setExpandedHouseholdNo(null);
      setFamilyMembers([]);
      return;
    }

    setExpandedRowId(person.id);
    setExpandedHouseholdNo(person.household_no);
    setFamilyLoading(true);

    try {
      let famQuery = supabase
        .from('households')
        .select('*')
        .eq('household_no', person.household_no);
      if (person.district) famQuery = famQuery.eq('district', person.district);
      else if (districtFilter) famQuery = famQuery.in('district', districtFilter);
      if (person.township) famQuery = famQuery.eq('township', person.township);
      else if (townshipFilter) famQuery = famQuery.in('township', townshipFilter);
      if (person.ward_village_group) famQuery = famQuery.eq('ward_village_group', person.ward_village_group);
      const { data, error } = await famQuery;

      if (error) throw error;

      const relationshipOrder = { '\u1026\u1038\u1005\u102E\u1038': 1, '\u1007\u1014\u102E\u1038': 2, '\u1001\u1004\u103A\u1015\u103D\u1014\u103A\u1038': 2, '\u101E\u102C\u1038': 3, '\u101E\u1019\u102E\u1038': 3 };
      const sortedData = [...(data || [])].sort((a, b) => {
        const orderA = relationshipOrder[a.household_relationship] || 99;
        const orderB = relationshipOrder[b.household_relationship] || 99;
        return orderA - orderB;
      });

      setFamilyMembers(sortedData);
    } catch (err) {
      console.error(err);
      alert('Error fetching family data: ' + err.message);
    } finally {
      setFamilyLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-8 p-6 sm:p-8 xl:p-10 max-w-7xl xl:max-w-[1440px] mx-auto">
      
      {/* Header */}
      <div>
        <h2 style={{ fontSize: '20px', margin: '0 0 8px 0', color: '#1A1A1A', fontWeight: '500', letterSpacing: '0.02em' }}>
          DATA VERIFICATION
        </h2>
        <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', fontFamily: "'Inter', sans-serif", textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Strictly verify household members.
        </p>
      </div>

      {/* VERIFICATION FORM */}
      <div className="bg-white border border-gray-200">
        <div className="px-6 xl:px-8 py-4 border-b border-gray-200 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-gray-900 flex items-center gap-2 uppercase letter-spacing-0.05">
            <Search size={14} className="text-gray-900" /> 
            Verification Parameters
          </h3>
        </div>
        <div className="p-6 xl:p-8">
          <form onSubmit={handleVerify}>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 xl:gap-5 mb-8">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">HOUSEHOLD NO.</label>
                <input 
                  type="text" 
                  name="household_no" 
                  value={formData.household_no} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter Household Number"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">NAME</label>
                <input 
                  type="text" 
                  name="name" 
                  value={formData.name} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">FATHER'S NAME</label>
                <input 
                  type="text" 
                  name="fathers_name" 
                  value={formData.fathers_name} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter father's name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">WARD</label>
                <input 
                  type="text" 
                  name="ward" 
                  value={formData.ward} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter ward name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">VILLAGE</label>
                <input 
                  type="text" 
                  name="village" 
                  value={formData.village} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter village name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">GROUP</label>
                <input 
                  type="text" 
                  name="group" 
                  value={formData.group} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter group name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">TOWNSHIP</label>
                <input 
                  type="text" 
                  name="township" 
                  value={formData.township} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter township name"
                  autoComplete="off"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1 uppercase letter-spacing-0.02">DISTRICT</label>
                <input 
                  type="text" 
                  name="district" 
                  value={formData.district} 
                  onChange={handleChange}
                  className="w-full px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs"
                  placeholder="Enter district name"
                  autoComplete="off"
                />
              </div>
            </div>

            {/* Previous ID No. - 4 Box Search */}
            <div className="mb-6">
              <label className="block text-xs font-medium text-gray-600 mb-2 uppercase letter-spacing-0.02">
                PREVIOUS ID NO. (NRC)
              </label>
              <div className="flex items-center gap-1 sm:gap-2 w-full max-w-xl">
                <input 
                  type="text" 
                  name="previous_id_region" 
                  value={formData.previous_id_region} 
                  onChange={handleChange}
                  className="flex-[2] min-w-0 px-1 sm:px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs text-center"
                  placeholder="၁၃"
                  maxLength="3"
                />
                <span className="flex-shrink-0 text-gray-500 font-medium text-xs sm:text-sm">/</span>
                <input 
                  type="text" 
                  name="previous_id_township" 
                  value={formData.previous_id_township} 
                  onChange={handleChange}
                  className="flex-[3] min-w-0 px-1 sm:px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs text-center"
                  placeholder="နခန"
                  maxLength="5"
                />
                <span className="flex-shrink-0 text-gray-500 font-medium text-xs sm:text-sm">(</span>
                <input 
                  type="text" 
                  name="previous_id_type" 
                  value={formData.previous_id_type} 
                  onChange={handleChange}
                  className="flex-[2] min-w-0 px-1 sm:px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs text-center"
                  placeholder="နိုင်"
                  maxLength="4"
                />
                <span className="flex-shrink-0 text-gray-500 font-medium text-xs sm:text-sm">)</span>
                <input 
                  type="text" 
                  name="previous_id_serial" 
                  value={formData.previous_id_serial} 
                  onChange={handleChange}
                  className="flex-[4] min-w-0 px-1 sm:px-3 py-2 bg-white border border-gray-200 rounded-none focus:outline-none focus:border-gray-900 transition-colors text-xs text-center"
                  placeholder="၀၉၆၉၁၅"
                  maxLength="8"
                />
              </div>
            </div>
            
            <div className="flex items-center gap-4">
              <button 
                type="submit" 
                disabled={loading}
                onMouseOver={e => { if (!loading) { e.currentTarget.style.backgroundColor = '#FFFFFF'; e.currentTarget.style.color = '#1A1A1A'; } }}
                onMouseOut={e => { if (!loading) { e.currentTarget.style.backgroundColor = '#1A1A1A'; e.currentTarget.style.color = '#FFFFFF'; } }}
                style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#1A1A1A',
                  color: '#FFFFFF', fontWeight: '500', fontSize: '11px',
                  cursor: loading ? 'not-allowed' : 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em',
                  opacity: loading ? 0.5 : 1,
                  transition: 'background-color 120ms cubic-bezier(0.23,1,0.32,1), color 120ms cubic-bezier(0.23,1,0.32,1)'
                }}
              >
                {loading ? <RotateCcw size={13} className="animate-spin" /> : null}
                VERIFY DATA
              </button>
              <button 
                type="button" 
                onClick={handleClear}
                disabled={loading}
                onMouseOver={e => { e.currentTarget.style.backgroundColor = '#F9FAFB'; }}
                onMouseOut={e => { e.currentTarget.style.backgroundColor = '#FFFFFF'; }}
                style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#FFFFFF',
                  color: '#1A1A1A', fontWeight: '500', fontSize: '11px',
                  cursor: loading ? 'not-allowed' : 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em',
                  opacity: loading ? 0.5 : 1,
                  transition: 'background-color 120ms cubic-bezier(0.23,1,0.32,1)'
                }}
              >
                CLEAR FILTERS
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Error state */}
      {verifyError && !loading && (
        <div className="border border-gray-200">
          <EmptyState
            type={verifyError.offline ? 'offline' : 'error'}
            message={verifyError.offline
              ? 'The device is offline. Reconnect and try again.'
              : 'Could not fetch records from the database.'}
            detail={verifyError.message}
            action={{ label: 'Retry', onClick: () => { setVerifyError(null); } }}
          />
        </div>
      )}

      {/* VERIFICATION RESULTS */}
      {hasSearched && !loading && results && !verifyError && (
        <div>
          {results.length === 0 ? (
            <div className="border border-gray-200">
              <EmptyState
                type="no-results"
                title="No Records Found"
                message="No household members match the search criteria. Check the spelling or try fewer filters."
                action={{ label: 'Clear Filters', onClick: handleClear }}
              />
            </div>
          ) : (
            <div className="space-y-4">
              <div className="tps-success-enter flex items-center gap-2 mb-2">
                <CheckCircle2 size={16} className="text-gray-900" />
                <h3 className="font-semibold text-gray-900 text-sm uppercase">Verification Successful: {results.length} Match(es) Found</h3>
              </div>
              
              <TpsScrollWrapper>
                  <table className="w-full text-left border-collapse whitespace-nowrap text-xs">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-200">
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">No.</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Household No.</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Name</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Date of Birth</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Gender</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Father's Name</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Mother's Name</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Relationship</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Occupation</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Previous ID</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Ta'ang ID</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Nationality</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Resident Status</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Religious</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">House NO.</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Ward / Village</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Township</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">District</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05">Submission Date</th>
                        <th className="px-4 py-3 text-gray-600 font-semibold uppercase letter-spacing-0.05 text-center sticky right-0 bg-gray-50 border-l border-gray-200">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results.map((person, index) => (
                        <React.Fragment key={person.id}>
                          <tr
                            style={{
                              opacity: 0,
                              animation: `tps-page-in 200ms cubic-bezier(0.23,1,0.32,1) ${Math.min(index * 40, 200)}ms both`,
                            }}
                            className={`border-b border-gray-100 hover:bg-gray-50 transition-colors ${expandedRowId === person.id ? 'bg-gray-50' : ''}`}>
                            <td className="px-4 py-3 text-gray-500 font-mono">{index + 1}</td>
                            <td className="px-4 py-3 font-semibold text-gray-900 font-mono">{highlight(person.household_no, formData.household_no)}</td>
                            <td className="px-4 py-3 font-medium text-gray-900">{highlight(person.name, formData.name)}</td>
                            <td className="px-4 py-3 text-gray-700 font-mono">{person.date_of_birth || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.gender || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{highlight(person.fathers_name, formData.fathers_name)}</td>
                            <td className="px-4 py-3 text-gray-700">{person.mothers_name || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.household_relationship || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.occupation || '-'}</td>
                            <td className="px-4 py-3 text-gray-700 font-mono">{highlight(person.previous_id_no, formData.previous_id_region, formData.previous_id_township, formData.previous_id_type, formData.previous_id_serial)}</td>
                            <td className="px-4 py-3 text-gray-700 font-mono">{person.taang_land_id_no || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.nationality || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.resident_status || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{person.religious || '-'}</td>
                            <td className="px-4 py-3 text-gray-700 font-mono">{person.house_no || '-'}</td>
                            <td className="px-4 py-3 text-gray-700">{highlight(person.ward_village_group, formData.ward, formData.village, formData.group)}</td>
                            <td className="px-4 py-3 text-gray-700">{highlight(person.township, formData.township)}</td>
                            <td className="px-4 py-3 text-gray-700">{highlight(person.district, formData.district)}</td>
                            <td className="px-4 py-3 text-gray-700 font-mono">{person.submission_date || person.created_at?.split('T')[0] || '-'}</td>
                            <td className="px-4 py-3 text-center sticky right-0 bg-white border-l border-gray-200">
                              <button
                                onClick={() => handleViewFamily(person)}
                                className={`inline-flex items-center gap-1 px-3 py-1 border text-xs font-medium transition-[background-color,color,border-color] duration-100 ${
                                  expandedRowId === person.id
                                    ? 'bg-gray-900 text-white border-transparent'
                                    : 'bg-white text-gray-900 border-gray-900'
                                }`}
                              >
                                {expandedRowId === person.id ? 'CLOSE' : 'VIEW FAMILY'}
                              </button>
                            </td>
                          </tr>
                          
                          {/* INLINE FAMILY RECORDS PANEL */}
                          {expandedRowId === person.id && (
                            <tr>
                              <td colSpan="20" className="p-0 bg-gray-50 border-b border-gray-200">
                                <div className="tps-panel-enter p-6">
                                  <div className="bg-white border border-gray-200 tps-responsive-table">
                                    <div className="px-6 py-3 border-b border-gray-200 flex items-center justify-between">
                                      <h3 className="font-semibold text-gray-900 flex items-center gap-2 text-xs uppercase letter-spacing-0.05">
                                        Family Records - Household: {expandedHouseholdNo}
                                      </h3>
                                      <button
                                        onClick={() => { setExpandedRowId(null); setExpandedHouseholdNo(null); setFamilyMembers([]); }}
                                        className="text-gray-500 hover:text-gray-900 transition-colors"
                                      >
                                        <X size={14} />
                                      </button>
                                    </div>

                                    {familyLoading ? (
                                      <div className="flex flex-col items-center justify-center py-12 gap-3" style={{ color: '#4A6572' }}>
                                        <Loader2 className="animate-spin" size={24} style={{ color: '#4A6572' }} />
                                        <span className="font-medium text-xs">Loading family members...</span>
                                      </div>
                                    ) : (
                                      <TpsScrollWrapper>
                                        {familyMembers.length === 0 ? (
                                          <div className="text-center text-gray-500 py-8 text-xs">No family members found for this household.</div>
                                        ) : (
                                          <table className="w-full text-left border-collapse whitespace-nowrap text-xs">
                                            <thead>
                                              <tr className="bg-gray-50 border-b border-gray-200">
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">No.</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Household No.</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Name</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Date of Birth</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Gender</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Father's Name</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Mother's Name</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Relationship</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Occupation</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Previous ID</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Ta'ang ID</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Nationality</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Resident Status</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Religious</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">House NO.</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Ward / Village</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Township</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">District</th>
                                                <th className="px-4 py-2.5 text-gray-600 font-semibold uppercase letter-spacing-0.05">Submission Date</th>
                                              </tr>
                                            </thead>
                                            <tbody>
                                              {familyMembers.map((member, i) => (
                                                <tr
                                                  key={member.id}
                                                  style={{
                                                    opacity: 0,
                                                    animation: `tps-page-in 180ms cubic-bezier(0.23,1,0.32,1) ${Math.min(i * 40, 240)}ms both`,
                                                  }}
                                                  className={`border-b border-gray-100 transition-colors hover:bg-gray-50 ${
                                                    member.household_relationship === '\u1026\u1038\u1005\u102E\u1038' ? 'bg-gray-50' : ''
                                                  }`}
                                                >
                                                  <td className="px-4 py-2.5 text-gray-500 font-mono">{i + 1}</td>
                                                  <td className="px-4 py-2.5 font-semibold text-gray-900 font-mono">{member.household_no}</td>
                                                  <td className="px-4 py-2.5 font-medium text-gray-900">
                                                    {member.name}
                                                    {member.household_relationship === '\u1026\u1038\u1005\u102E\u1038' && (
                                                      <span className="ml-2 border border-gray-900 text-gray-900 px-1 py-0.5 text-[9px] font-bold uppercase">HEAD</span>
                                                    )}
                                                  </td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-mono">{member.date_of_birth || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.gender || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.fathers_name || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.mothers_name || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-medium">{member.household_relationship || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.occupation || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-mono">{member.previous_id_no || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-mono">{member.taang_land_id_no || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.nationality || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.resident_status || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.religious || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-mono">{member.house_no || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.ward_village_group || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.township || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700">{member.district || '-'}</td>
                                                  <td className="px-4 py-2.5 text-gray-700 font-mono">{member.submission_date || member.created_at?.split('T')[0] || '-'}</td>
                                                </tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        )}
                                        {familyMembers.length > 0 && (
                                          <>
                                            <div className="px-6 py-2.5 bg-gray-50 border-t border-gray-200 text-xs text-gray-600 font-medium flex flex-wrap items-center gap-x-5 gap-y-1 font-mono">
                                              <span>Total Members: {familyMembers.length}</span>
                                              <span>|</span>
                                              <span>Male: {familyMembers.filter(m => m.gender && (m.gender.includes('\u1000\u103B\u102C\u1038') || m.gender.trim() === '\u1000')).length}</span>
                                              <span>Female: {familyMembers.filter(m => m.gender && !(m.gender.includes('\u1000\u103B\u102C\u1038') || m.gender.trim() === '\u1000')).length}</span>
                                              <span>|</span>
                                              <span>Under 16: {familyMembers.filter(m => { const age = getAge(m.date_of_birth); return age !== null && age < 16; }).length}</span>
                                              <span>16 - 60: {familyMembers.filter(m => { const age = getAge(m.date_of_birth); return age !== null && age >= 16 && age <= 60; }).length}</span>
                                              <span>Above 60: {familyMembers.filter(m => { const age = getAge(m.date_of_birth); return age !== null && age > 60; }).length}</span>
                                            </div>
                                            {!isViewOnly && (
                                              <div className="px-6 py-3 bg-white border-t border-gray-200 flex flex-wrap items-center justify-end gap-3">
                                                <span className="text-[11px] text-gray-500 uppercase letter-spacing-0.05 mr-auto">Print / Export Household Registration</span>
                                                <button
                                                  type="button"
                                                  onClick={() => handlePrintPdf(expandedHouseholdNo, familyMembers)}
                                                  onMouseOver={e => { e.currentTarget.style.backgroundColor = '#FFFFFF'; e.currentTarget.style.color = '#1A1A1A'; }}
                                                  onMouseOut={e => { e.currentTarget.style.backgroundColor = '#1A1A1A'; e.currentTarget.style.color = '#FFFFFF'; }}
                                                  style={{
                                                    display: 'flex', alignItems: 'center', gap: '6px',
                                                    padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#1A1A1A',
                                                    color: '#FFFFFF', fontWeight: '500', fontSize: '11px',
                                                    cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em',
                                                    transition: 'background-color 120ms cubic-bezier(0.23,1,0.32,1), color 120ms cubic-bezier(0.23,1,0.32,1)'
                                                  }}
                                                >
                                                  <Printer size={13} />
                                                  Print PDF
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() => handleExportExcel(expandedHouseholdNo, familyMembers)}
                                                  onMouseOver={e => { e.currentTarget.style.backgroundColor = '#F9FAFB'; }}
                                                  onMouseOut={e => { e.currentTarget.style.backgroundColor = '#FFFFFF'; }}
                                                  style={{
                                                    display: 'flex', alignItems: 'center', gap: '6px',
                                                    padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#FFFFFF',
                                                    color: '#1A1A1A', fontWeight: '500', fontSize: '11px',
                                                    cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em',
                                                    transition: 'background-color 120ms cubic-bezier(0.23,1,0.32,1)'
                                                  }}
                                                >
                                                  <FileSpreadsheet size={13} />
                                                  Export Excel
                                                </button>
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </TpsScrollWrapper>
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </TpsScrollWrapper>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };
    
    export default Verification;

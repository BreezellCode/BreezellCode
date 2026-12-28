import { el, keepTypingInField, t } from './kit';
import type { Grid } from './sheet';
import { choiceField, textField } from './sheet-side';
import { onPhone } from './touch';

/** What each function takes, in the words of its help in English; `[ ]` may be left out, `…` goes on. */
const SIGNATURES: Record<string, string> = {
	math: 'SUM(number1,[number2],…) SUMIF(range,criteria,[sum_range]) SUMIFS(sum_range,criteria_range1,criteria1,…) SUMPRODUCT(array1,[array2],…) SUBTOTAL(function_num,ref1,…) AGGREGATE(function_num,options,ref1,…) PRODUCT(number1,…) ROUND(number,num_digits) ROUNDUP(number,num_digits) ROUNDDOWN(number,num_digits) MROUND(number,multiple) INT(number) TRUNC(number,[num_digits]) CEILING(number,significance) CEILING.MATH(number,[significance],[mode]) FLOOR(number,significance) FLOOR.MATH(number,[significance],[mode]) MOD(number,divisor) QUOTIENT(numerator,denominator) ABS(number) SIGN(number) SQRT(number) POWER(number,power) EXP(number) LN(number) LOG(number,[base]) LOG10(number) FACT(number) FACTDOUBLE(number) COMBIN(number,number_chosen) COMBINA(number,number_chosen) MULTINOMIAL(number1,…) GCD(number1,…) LCM(number1,…) PI() RAND() RANDBETWEEN(bottom,top) RANDARRAY([rows],[columns],[min],[max],[integer]) SEQUENCE(rows,[columns],[start],[step]) EVEN(number) ODD(number) SUMSQ(number1,…) SUMX2MY2(array_x,array_y) SUMX2PY2(array_x,array_y) SUMXMY2(array_x,array_y) SERIESSUM(x,n,m,coefficients) SQRTPI(number) MMULT(array1,array2) MINVERSE(array) MDETERM(array) MUNIT(dimension) ROMAN(number,[form]) ARABIC(text) BASE(number,radix,[min_length]) DECIMAL(text,radix) DEGREES(angle) RADIANS(angle) SIN(number) COS(number) TAN(number) COT(number) SEC(number) CSC(number) ASIN(number) ACOS(number) ATAN(number) ATAN2(x_num,y_num) ACOT(number) SINH(number) COSH(number) TANH(number) COTH(number) SECH(number) CSCH(number) ASINH(number) ACOSH(number) ATANH(number) ACOTH(number)',
	statistics:
		"AVERAGE(number1,[number2],…) AVERAGEIF(range,criteria,[average_range]) AVERAGEIFS(average_range,criteria_range1,criteria1,…) COUNT(value1,…) COUNTA(value1,…) COUNTBLANK(range) COUNTIF(range,criteria) COUNTIFS(criteria_range1,criteria1,…) MAX(number1,…) MIN(number1,…) MAXIFS(max_range,criteria_range1,criteria1,…) MINIFS(min_range,criteria_range1,criteria1,…) MEDIAN(number1,…) MODE.SNGL(number1,…) MODE.MULT(number1,…) LARGE(array,k) SMALL(array,k) RANK.EQ(number,ref,[order]) RANK.AVG(number,ref,[order]) PERCENTOF(data_subset,data_all) PERCENTILE.INC(array,k) PERCENTILE.EXC(array,k) PERCENTRANK.INC(array,x,[significance]) PERCENTRANK.EXC(array,x,[significance]) QUARTILE.INC(array,quart) QUARTILE.EXC(array,quart) STDEV.S(number1,…) STDEV.P(number1,…) VAR.S(number1,…) VAR.P(number1,…) AVEDEV(number1,…) DEVSQ(number1,…) GEOMEAN(number1,…) HARMEAN(number1,…) TRIMMEAN(array,percent) SKEW(number1,…) SKEW.P(number1,…) KURT(number1,…) STANDARDIZE(x,mean,standard_dev) FREQUENCY(data_array,bins_array) CORREL(array1,array2) COVARIANCE.P(array1,array2) COVARIANCE.S(array1,array2) SLOPE(known_y's,known_x's) INTERCEPT(known_y's,known_x's) RSQ(known_y's,known_x's) STEYX(known_y's,known_x's) FORECAST.LINEAR(x,known_y's,known_x's) TREND(known_y's,[known_x's],[new_x's],[const]) GROWTH(known_y's,[known_x's],[new_x's],[const]) LINEST(known_y's,[known_x's],[const],[stats]) LOGEST(known_y's,[known_x's],[const],[stats]) NORM.DIST(x,mean,standard_dev,cumulative) NORM.INV(probability,mean,standard_dev) NORM.S.DIST(z,cumulative) NORM.S.INV(probability) T.DIST(x,deg_freedom,cumulative) T.DIST.2T(x,deg_freedom) T.DIST.RT(x,deg_freedom) T.INV(probability,deg_freedom) T.INV.2T(probability,deg_freedom) T.TEST(array1,array2,tails,type) Z.TEST(array,x,[sigma]) F.DIST(x,deg_freedom1,deg_freedom2,cumulative) F.DIST.RT(x,deg_freedom1,deg_freedom2) F.INV(probability,deg_freedom1,deg_freedom2) F.INV.RT(probability,deg_freedom1,deg_freedom2) F.TEST(array1,array2) CHISQ.DIST(x,deg_freedom,cumulative) CHISQ.DIST.RT(x,deg_freedom) CHISQ.INV(probability,deg_freedom) CHISQ.INV.RT(probability,deg_freedom) CHISQ.TEST(actual_range,expected_range) BINOM.DIST(number_s,trials,probability_s,cumulative) BINOM.DIST.RANGE(trials,probability_s,number_s,[number_s2]) BINOM.INV(trials,probability_s,alpha) NEGBINOM.DIST(number_f,number_s,probability_s,cumulative) HYPGEOM.DIST(sample_s,number_sample,population_s,number_pop,cumulative) POISSON.DIST(x,mean,cumulative) EXPON.DIST(x,lambda,cumulative) GAMMA(x) GAMMALN(x) GAMMA.DIST(x,alpha,beta,cumulative) GAMMA.INV(probability,alpha,beta) BETA.DIST(x,alpha,beta,cumulative,[A],[B]) BETA.INV(probability,alpha,beta,[A],[B]) LOGNORM.DIST(x,mean,standard_dev,cumulative) LOGNORM.INV(probability,mean,standard_dev) WEIBULL.DIST(x,alpha,beta,cumulative) CONFIDENCE.NORM(alpha,standard_dev,size) CONFIDENCE.T(alpha,standard_dev,size) FISHER(x) FISHERINV(y) PHI(x) GAUSS(z) PERMUT(number,number_chosen) PERMUTATIONA(number,number_chosen) PROB(x_range,prob_range,lower_limit,[upper_limit]) AVERAGEA(value1,…) MAXA(value1,…) MINA(value1,…) STDEVA(value1,…) STDEVPA(value1,…) VARA(value1,…) VARPA(value1,…)",
	logic: 'IF(logical_test,value_if_true,[value_if_false]) IFS(logical_test1,value_if_true1,…) IFERROR(value,value_if_error) IFNA(value,value_if_na) SWITCH(expression,value1,result1,[default_or_value2],…) AND(logical1,…) OR(logical1,…) XOR(logical1,…) NOT(logical) TRUE() FALSE() LET(name1,name_value1,…,calculation) LAMBDA([parameter1],…,calculation) MAP(array1,…,lambda) REDUCE([initial_value],array,lambda) SCAN([initial_value],array,lambda) BYROW(array,lambda) BYCOL(array,lambda) MAKEARRAY(rows,columns,lambda)',
	lookup: 'XLOOKUP(lookup_value,lookup_array,return_array,[if_not_found],[match_mode],[search_mode]) VLOOKUP(lookup_value,table_array,col_index_num,[range_lookup]) HLOOKUP(lookup_value,table_array,row_index_num,[range_lookup]) LOOKUP(lookup_value,lookup_vector,[result_vector]) INDEX(array,row_num,[column_num]) MATCH(lookup_value,lookup_array,[match_type]) XMATCH(lookup_value,lookup_array,[match_mode],[search_mode]) FILTER(array,include,[if_empty]) SORT(array,[sort_index],[sort_order],[by_col]) SORTBY(array,by_array1,[sort_order1],…) UNIQUE(array,[by_col],[exactly_once]) TAKE(array,rows,[columns]) DROP(array,rows,[columns]) CHOOSECOLS(array,col_num1,…) CHOOSEROWS(array,row_num1,…) VSTACK(array1,…) HSTACK(array1,…) TOCOL(array,[ignore],[scan_by_column]) TOROW(array,[ignore],[scan_by_column]) WRAPROWS(vector,wrap_count,[pad_with]) WRAPCOLS(vector,wrap_count,[pad_with]) EXPAND(array,rows,[columns],[pad_with]) TRANSPOSE(array) CHOOSE(index_num,value1,…) OFFSET(reference,rows,cols,[height],[width]) INDIRECT(ref_text,[a1]) ADDRESS(row_num,column_num,[abs_num],[a1],[sheet_text]) ROW([reference]) ROWS(array) COLUMN([reference]) COLUMNS(array) AREAS(reference) HYPERLINK(link_location,[friendly_name]) FORMULATEXT(reference)',
	text: 'CONCAT(text1,…) TEXTJOIN(delimiter,ignore_empty,text1,…) LEFT(text,[num_chars]) RIGHT(text,[num_chars]) MID(text,start_num,num_chars) LEN(text) FIND(find_text,within_text,[start_num]) SEARCH(find_text,within_text,[start_num]) REPLACE(old_text,start_num,num_chars,new_text) SUBSTITUTE(text,old_text,new_text,[instance_num]) TEXT(value,format_text) TEXTBEFORE(text,delimiter,[instance_num],[match_mode],[match_end],[if_not_found]) TEXTAFTER(text,delimiter,[instance_num],[match_mode],[match_end],[if_not_found]) TEXTSPLIT(text,col_delimiter,[row_delimiter],[ignore_empty],[match_mode],[pad_with]) TRIM(text) CLEAN(text) UPPER(text) LOWER(text) PROPER(text) EXACT(text1,text2) REPT(text,number_times) VALUE(text) NUMBERVALUE(text,[decimal_separator],[group_separator]) FIXED(number,[decimals],[no_commas]) DOLLAR(number,[decimals]) CHAR(number) CODE(text) UNICHAR(number) UNICODE(text) T(value) ASC(text) DBCS(text) LENB(text) LEFTB(text,[num_bytes]) RIGHTB(text,[num_bytes]) MIDB(text,start_num,num_bytes) REGEXTEST(text,pattern,[case_sensitivity]) REGEXEXTRACT(text,pattern,[return_mode],[case_sensitivity]) REGEXREPLACE(text,pattern,replacement,[occurrence],[case_sensitivity]) VALUETOTEXT(value,[format]) ARRAYTOTEXT(array,[format]) ENCODEURL(text)',
	date: 'TODAY() NOW() DATE(year,month,day) TIME(hour,minute,second) YEAR(serial_number) MONTH(serial_number) DAY(serial_number) HOUR(serial_number) MINUTE(serial_number) SECOND(serial_number) WEEKDAY(serial_number,[return_type]) WEEKNUM(serial_number,[return_type]) ISOWEEKNUM(date) EDATE(start_date,months) EOMONTH(start_date,months) DAYS(end_date,start_date) DATEDIF(start_date,end_date,unit) DAYS360(start_date,end_date,[method]) NETWORKDAYS(start_date,end_date,[holidays]) NETWORKDAYS.INTL(start_date,end_date,[weekend],[holidays]) WORKDAY(start_date,days,[holidays]) WORKDAY.INTL(start_date,days,[weekend],[holidays]) YEARFRAC(start_date,end_date,[basis]) DATEVALUE(date_text) TIMEVALUE(time_text)',
	finance:
		'PMT(rate,nper,pv,[fv],[type]) IPMT(rate,per,nper,pv,[fv],[type]) PPMT(rate,per,nper,pv,[fv],[type]) CUMIPMT(rate,nper,pv,start_period,end_period,type) CUMPRINC(rate,nper,pv,start_period,end_period,type) PV(rate,nper,pmt,[fv],[type]) FV(rate,nper,pmt,[pv],[type]) FVSCHEDULE(principal,schedule) NPER(rate,pmt,pv,[fv],[type]) RATE(nper,pmt,pv,[fv],[type],[guess]) NPV(rate,value1,…) XNPV(rate,values,dates) IRR(values,[guess]) XIRR(values,dates,[guess]) MIRR(values,finance_rate,reinvest_rate) EFFECT(nominal_rate,npery) NOMINAL(effect_rate,npery) RRI(nper,pv,fv) PDURATION(rate,pv,fv) SLN(cost,salvage,life) SYD(cost,salvage,life,per) DB(cost,salvage,life,period,[month]) DDB(cost,salvage,life,period,[factor]) VDB(cost,salvage,life,start_period,end_period,[factor],[no_switch]) ISPMT(rate,per,nper,pv) PRICE(settlement,maturity,rate,yld,redemption,frequency,[basis]) YIELD(settlement,maturity,rate,pr,redemption,frequency,[basis]) DURATION(settlement,maturity,coupon,yld,frequency,[basis]) MDURATION(settlement,maturity,coupon,yld,frequency,[basis]) ACCRINT(issue,first_interest,settlement,rate,par,frequency,[basis]) ACCRINTM(issue,settlement,rate,par,[basis]) DISC(settlement,maturity,pr,redemption,[basis]) INTRATE(settlement,maturity,investment,redemption,[basis]) RECEIVED(settlement,maturity,investment,discount,[basis]) PRICEDISC(settlement,maturity,discount,redemption,[basis]) PRICEMAT(settlement,maturity,issue,rate,yld,[basis]) YIELDMAT(settlement,maturity,issue,rate,pr,[basis]) YIELDDISC(settlement,maturity,pr,redemption,[basis]) TBILLEQ(settlement,maturity,discount) TBILLPRICE(settlement,maturity,discount) TBILLYIELD(settlement,maturity,pr) COUPNUM(settlement,maturity,frequency,[basis]) COUPPCD(settlement,maturity,frequency,[basis]) COUPNCD(settlement,maturity,frequency,[basis]) COUPDAYBS(settlement,maturity,frequency,[basis]) COUPDAYS(settlement,maturity,frequency,[basis]) COUPDAYSNC(settlement,maturity,frequency,[basis]) DOLLARDE(fractional_dollar,fraction) DOLLARFR(decimal_dollar,fraction)',
	information:
		'ISBLANK(value) ISNUMBER(value) ISTEXT(value) ISNONTEXT(value) ISLOGICAL(value) ISERROR(value) ISERR(value) ISNA(value) ISREF(value) ISFORMULA(reference) ISEVEN(number) ISODD(number) N(value) NA() TYPE(value) ERROR.TYPE(error_val) CELL(info_type,[reference]) SHEET([value]) SHEETS([reference])',
	engineering:
		'CONVERT(number,from_unit,to_unit) BIN2DEC(number) BIN2HEX(number,[places]) BIN2OCT(number,[places]) DEC2BIN(number,[places]) DEC2HEX(number,[places]) DEC2OCT(number,[places]) HEX2DEC(number) HEX2BIN(number,[places]) HEX2OCT(number,[places]) OCT2DEC(number) OCT2BIN(number,[places]) OCT2HEX(number,[places]) BITAND(number1,number2) BITOR(number1,number2) BITXOR(number1,number2) BITLSHIFT(number,shift_amount) BITRSHIFT(number,shift_amount) DELTA(number1,[number2]) GESTEP(number,[step]) ERF(lower_limit,[upper_limit]) ERFC(x) COMPLEX(real_num,i_num,[suffix]) IMREAL(inumber) IMAGINARY(inumber) IMABS(inumber) IMARGUMENT(inumber) IMCONJUGATE(inumber) IMSUM(inumber1,…) IMSUB(inumber1,inumber2) IMPRODUCT(inumber1,…) IMDIV(inumber1,inumber2) IMPOWER(inumber,number) IMSQRT(inumber) IMEXP(inumber) IMLN(inumber)',
	database:
		'DSUM(database,field,criteria) DCOUNT(database,field,criteria) DCOUNTA(database,field,criteria) DAVERAGE(database,field,criteria) DMAX(database,field,criteria) DMIN(database,field,criteria) DGET(database,field,criteria) DPRODUCT(database,field,criteria) DSTDEV(database,field,criteria) DSTDEVP(database,field,criteria) DVAR(database,field,criteria) DVARP(database,field,criteria)',
};
/** Names that older files use for the same function. */
const NEW_NAMES: Record<string, string> = {
	STDEV: 'STDEV.S',
	STDEVP: 'STDEV.P',
	VAR: 'VAR.S',
	VARP: 'VAR.P',
	RANK: 'RANK.EQ',
	MODE: 'MODE.SNGL',
	PERCENTILE: 'PERCENTILE.INC',
	PERCENTRANK: 'PERCENTRANK.INC',
	QUARTILE: 'QUARTILE.INC',
	FORECAST: 'FORECAST.LINEAR',
	NORMDIST: 'NORM.DIST',
	NORMINV: 'NORM.INV',
	NORMSINV: 'NORM.S.INV',
	COVAR: 'COVARIANCE.P',
	CONCATENATE: 'CONCAT',
	CONFIDENCE: 'CONFIDENCE.NORM',
	BINOMDIST: 'BINOM.DIST',
	POISSON: 'POISSON.DIST',
	EXPONDIST: 'EXPON.DIST',
	WEIBULL: 'WEIBULL.DIST',
	GAMMAINV: 'GAMMA.INV',
	GAMMADIST: 'GAMMA.DIST',
	TTEST: 'T.TEST',
	FTEST: 'F.TEST',
	CHITEST: 'CHISQ.TEST',
	ZTEST: 'Z.TEST',
	LOGINV: 'LOGNORM.INV',
	CRITBINOM: 'BINOM.INV',
	TINV: 'T.INV.2T',
	FINV: 'F.INV.RT',
	CHIINV: 'CHISQ.INV.RT',
	CHIDIST: 'CHISQ.DIST.RT',
	FDIST: 'F.DIST.RT',
	JIS: 'DBCS',
	PEARSON: 'CORREL',
};
interface Told {
	name: string;
	args: string[];
	kind: string;
}
let signatures: Map<string, Told> | undefined;
const allSignatures = (): Map<string, Told> =>
	(signatures ??= new Map(
		Object.entries(SIGNATURES).flatMap(([kind, list]) =>
			[...list.matchAll(/([A-Z][A-Z\d.]*)\((.*?)\)(?= |$)/g)].map(
				match => [match[1], { name: match[1], args: match[2] ? match[2].split(/,(?![^[]*\])/) : [], kind }] as const,
			),
		),
	));
const signatureOf = (name: string): Told | undefined => {
	const upperName = name.toUpperCase();
	return allSignatures().get(upperName) ?? allSignatures().get(NEW_NAMES[upperName]);
};

/** The function the caret is in and which of its arguments, as far as a formula is typed. */
export function callAt(formula: string, caret: number): { name: string; arg: number } | undefined {
	const open: { name: string; arg: number }[] = [];
	let quote = '';
	let word = '';
	let arrayDepth = 0;
	for (let i = 1; i < caret; i++) {
		const char = formula[i];
		if (quote) {
			if (char === quote) {
				quote = '';
			}
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			word = '';
		} else if (/[\w.]/.test(char)) {
			word += char;
			continue;
		} else if (char === '(') {
			open.push({ name: word, arg: 0 });
		} else if (char === ')') {
			open.pop();
		} else if (char === '{') {
			arrayDepth++;
		} else if (char === '}') {
			arrayDepth--;
		} else if ((char === ',' || char === ';') && !arrayDepth && open.length) {
			open[open.length - 1].arg++;
		}
		word = '';
	}
	while (open.length && !open[open.length - 1].name) {
		open.pop();
	}
	return open.pop();
}
/** Its name and arguments, the one being typed in bold. */
export function functionHint(formula: string, caret: number): HTMLElement | undefined {
	const call = callAt(formula, caret);
	const signature = call && signatureOf(call.name);
	if (!signature) {
		return undefined;
	}
	const count = signature.args.length;
	const repeated = signature.args.indexOf('…');
	const current = repeated >= 0 && call!.arg >= repeated ? repeated : Math.min(call!.arg, count - 1);
	return el(
		'span',
		{},
		`${call!.name.toUpperCase()}(`,
		...signature.args.flatMap((arg, i) => [i ? ', ' : '', i === current ? el('b', {}, arg) : arg]),
		')',
	);
}

/** Every function by its kind, to be looked for and put into the cell. */
export function functionsPanel(grid: Grid): void {
	const known = new Set(grid.file.overview.functions);
	let kind = '';
	let search = '';
	const list = el('div', { class: 'functions' });
	const showHits = () => {
		const hits = [...allSignatures().values()]
			.filter(
				item =>
					known.has(item.name) &&
					(!kind || item.kind === kind) &&
					(!search || item.name.includes(search.toUpperCase()) || item.args.join().includes(search.toLowerCase())),
			)
			.sort((first, second) => (first.name < second.name ? -1 : 1));
		list.replaceChildren(
			...hits.map(item =>
				el(
					'button',
					{
						class: 'plain',
						type: 'button',
						onmousedown: (event: Event) => event.preventDefault(),
						onclick: () => {
							if (onPhone()) {
								/* it lies over the line that is written */
								grid.side.close();
							}
							void grid.editor.putFunction(item.name);
						},
					},
					el('b', {}, item.name),
					el('span', {}, `(${item.args.join(', ')})`),
				),
			),
		);
	};
	const searchField = textField('', () => {}, {
		placeholder: t('sheet.findFunction'),
		oninput: (event: Event) => {
			search = (event.target as HTMLInputElement).value.trim();
			showHits();
		},
	});
	searchField.addEventListener('keydown', keepTypingInField);
	grid.side.open(
		'functions',
		t('sheet.function'),
		[
			searchField,
			choiceField(
				[['', t('sheet.allFunctions')], ...Object.keys(SIGNATURES).map(id => [id, t(`sheet.kind.${id}`)] as [string, string])],
				'',
				value => {
					kind = value;
					showHits();
				},
			),
			list,
		],
		() => grid.focus(),
	);
	showHits();
	if (onPhone()) {
		/* the list needs the room of the keyboard */
		grid.editor.formulaField.blur();
	} else {
		searchField.focus();
	}
}

import type {
  ExpectedRowversion,
  RowversionedView,
} from "@myofficehrm/contracts";

import { api } from "./api";

async function apiData<T>(
  path: string,
  options?: Parameters<typeof api>[1],
): Promise<T> {
  return (await api<T>(path, options)).data;
}

export interface ListPage<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

/** The employee's registered record type (`02` §10.1). */
export const EMPLOYEE_RECORD_TYPE = "hrm.employee";

export interface EmployeeDto {
  id: string;
  employeeNumber: string;
  status: "active" | "inactive" | "terminated";
  userId: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  preferredName: string | null;
  workEmail: string | null;
  phone: string | null;
  personalEmail: string | null;
  dateOfBirth: string | null;
  legalEntityId: string | null;
  departmentId?: string | null;
  positionId?: string | null;
  locationId?: string | null;
  managerId?: string | null;
  workScheduleId?: string | null;
  holidayCalendarId?: string | null;
  customFields?: Record<string, unknown>;
}

export interface EmploymentDto {
  id: string;
  employeeId: string;
  status: string;
  jobTitle: string | null;
  departmentId: string | null;
  locationId: string | null;
  managerId: string | null;
  gradeId: string | null;
  costCenterId: string | null;
  employmentType: string | null;
  employmentBasis: string | null;
  startDate: string;
  probationEndDate: string | null;
  confirmationDate: string | null;
  endDate: string | null;
  version?: number;
}

export interface AddressDto {
  id: string;
  type: "home" | "mailing";
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

/** `GET /employees/:id` — the editable record: one `rowversion` covers the
 *  employee and both addresses. `addresses` is absent without
 *  `identity:read`. */
export interface EmployeeDetail extends EmployeeDto, RowversionedView {
  addresses?: { home: AddressDto | null; mailing: AddressDto | null };
}

type AddressPatch = Partial<Omit<AddressDto, "id" | "type">>;

export interface EmployeePatch extends Partial<
  Pick<
    EmployeeDto,
    | "firstName"
    | "middleName"
    | "lastName"
    | "preferredName"
    | "workEmail"
    | "phone"
    | "personalEmail"
    | "dateOfBirth"
    | "userId"
    | "workScheduleId"
    | "holidayCalendarId"
    | "customFields"
  >
> {
  addresses?: { home?: AddressPatch; mailing?: AddressPatch };
}

export const employeesApi = {
  list(params?: { q?: string; limit?: number; cursor?: string }) {
    const search = new URLSearchParams();
    if (params?.q !== undefined && params.q !== "") search.set("q", params.q);
    if (params?.limit !== undefined) search.set("limit", String(params.limit));
    if (params?.cursor !== undefined) search.set("cursor", params.cursor);
    const suffix = search.size === 0 ? "" : `?${search.toString()}`;
    return apiData<ListPage<EmployeeDto>>(`/employees${suffix}`);
  },
  get(id: string) {
    return apiData<EmployeeDetail>(`/employees/${id}`);
  },
  async patch(id: string, body: EmployeePatch & ExpectedRowversion) {
    return (
      await apiData<{ item: EmployeeDetail }>(`/employees/${id}`, {
        method: "PATCH",
        body,
      })
    ).item;
  },
  listEmployments(id: string) {
    return apiData<{ items: EmploymentDto[] }>(`/employees/${id}/employments`);
  },
};
